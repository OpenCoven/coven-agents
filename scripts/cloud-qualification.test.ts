// Included in pnpm test:unit. The local gateway child loads the server-only modules.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { decodeJwt } from "jose";
import WebSocket, { WebSocketServer } from "ws";

const random = () => randomBytes(32).toString("base64url");
const authorize = "/user_management/authorize";
const authenticate = "/user_management/authenticate";
const machines = "/api/desktop/machines";
const grant = "/api/desktop/grant";
const client = { client_id: "client_test" };

async function until(ok: () => boolean) {
  const deadline = Date.now() + 15_000;
  while (!ok()) {
    assert.ok(Date.now() < deadline, "Timed out waiting for the local fixture");
    // biome-ignore lint/performance/noAwaitInLoops: Bounded polling must be sequential.
    await wait(50);
  }
}

function certificates(dir: string) {
  writeFileSync(
    join(dir, "test.cnf"),
    "[req]\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\n[ext]\nsubjectAltName=IP:127.0.0.1\n"
  );
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-config",
      "test.cnf",
      "-subj",
      "/CN=localhost",
      "-keyout",
      "key.pem",
      "-out",
      "cert.pem",
    ],
    { cwd: dir, stdio: "ignore" }
  );
  chmodSync(join(dir, "key.pem"), 0o600);
  return readFileSync(join(dir, "cert.pem"));
}

function api(port: number, ca: Buffer) {
  return (
    path: string,
    options: {
      data?: object;
      bearer?: string;
      browser?: string;
      status?: number;
    } = {}
  ) => {
    const { data, bearer, browser, status = 200 } = options;
    const form = data instanceof URLSearchParams;
    const headers: Record<string, string> = {};
    if (bearer) {
      headers.authorization = `Bearer ${bearer}`;
    }
    if (browser) {
      headers["x-qualification"] = browser;
    }
    if (data) {
      headers["content-type"] = form
        ? "application/x-www-form-urlencoded"
        : "application/json";
    }
    return new Promise<{ text: string; location?: string }>(
      (resolve, reject) => {
        const req = request(
          {
            agent: false,
            ca,
            headers,
            host: "127.0.0.1",
            method: data ? "POST" : "GET",
            path,
            port,
          },
          (res) => {
            let text = "";
            res.on("data", (chunk) => {
              text += chunk;
            });
            res.on("end", () => {
              if (res.statusCode !== status) {
                reject(
                  new Error(`Expected ${status}, received ${res.statusCode}`)
                );
                return;
              }
              resolve({ location: res.headers.location, text });
            });
          }
        );
        req.on("error", reject);
        req.end(form ? data.toString() : JSON.stringify(data));
      }
    );
  };
}

async function login(
  call: ReturnType<typeof api>,
  browser: string,
  role: string
) {
  const verifier = random();
  const state = random();
  const params = new URLSearchParams({
    ...client,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    provider: "authkit",
    redirect_uri: "http://127.0.0.1:4567/callback",
    response_type: "code",
    state,
  });
  const page = await call(`${authorize}?${params}`, { browser });
  const ticket = /name="ticket" value="([\w-]+)"/u.exec(page.text)?.[1];
  assert.ok(ticket);
  const data = new URLSearchParams({ role, ticket });
  const redirect = await call(authorize, { data, status: 303 });
  await call(authorize, { data, status: 400 });
  const callback = new URL(redirect.location ?? "");
  assert.ok(callback.searchParams.get("state") === state);
  return {
    ...client,
    code: callback.searchParams.get("code"),
    code_verifier: verifier,
    grant_type: "authorization_code",
  };
}

test("private loopback PKCE, two identities, WSS grants, renewal, revocation and teardown", {
  timeout: 45_000,
}, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "desktop-test-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const ca = certificates(dir);
  const path = `/${randomBytes(32).toString("hex")}`;
  const upstream = new WebSocketServer({ host: "127.0.0.1", path, port: 0 });
  t.after(() => {
    for (const peer of upstream.clients) {
      peer.terminate();
    }
    upstream.close();
  });
  upstream.on("connection", (peer) => {
    peer.send(Buffer.from("RFB 003.008\n"));
    peer.on("message", (bytes) => peer.send(bytes));
  });
  await once(upstream, "listening");
  const server = upstream.address();
  assert.ok(server && typeof server !== "string");
  writeFileSync(
    join(dir, "desktop.json"),
    JSON.stringify({ path, port: server.port }),
    { mode: 0o600 }
  );
  const args = [
    "--import",
    "tsx",
    "--conditions=react-server",
    "scripts/fixtures/cloud-qualification.ts",
    "--local-qualification",
    dir,
  ];
  const refused = spawnSync(process.execPath, args, {
    env: { NODE_ENV: "production", PATH: process.env.PATH },
    timeout: 10_000,
  });
  assert.equal(refused.status, 1);
  assert.ok(!existsSync(join(dir, "browser.key")));
  const child = spawn(process.execPath, args, {
    env: { NODE_ENV: "test", PATH: process.env.PATH },
  });
  const exit = once(child, "exit");
  t.after(async () => {
    if (child.exitCode === null && !child.signalCode) {
      child.kill();
      await exit;
    }
  });
  const ready = join(dir, "ready.json");
  const key = join(dir, "browser.key");
  const stats = () => JSON.parse(readFileSync(join(dir, "stats.json"), "utf8"));
  const command = async (action: string) => {
    const target = join(dir, "command.json");
    writeFileSync(`${target}.tmp`, JSON.stringify({ action }), { mode: 0o600 });
    renameSync(`${target}.tmp`, target);
    await until(() => !existsSync(target));
  };
  await until(() => existsSync(ready) || child.exitCode !== null);
  assert.ok(existsSync(ready));
  const browser = readFileSync(key, "utf8");
  const { port } = JSON.parse(readFileSync(ready, "utf8"));
  const call = api(port, ca);
  await call(authorize, { status: 403 });
  await call(machines, { status: 401 });
  assert.equal((await login(call, browser, "decline")).code, null);
  const bad = await login(call, browser, "subscriber");
  await call(authenticate, {
    data: { ...bad, code_verifier: random() },
    status: 400,
  });
  await call(authenticate, { data: bad, status: 400 });
  const signIn = async (role: string) => {
    const data = await login(call, browser, role);
    const auth = await call(authenticate, { data });
    return JSON.parse(auth.text);
  };
  const alice = await signIn("subscriber");
  const bob = await signIn("guest");
  const list = async (bearer: string) =>
    JSON.parse((await call(machines, { bearer })).text);
  const owner = await list(alice.access_token);
  const other = await list(bob.access_token);
  assert.ok(
    owner.subscribed &&
      !other.subscribed &&
      other.machines.length === 0 &&
      owner.accountId !== other.accountId
  );
  const [{ id, name, status }] = owner.machines;
  assert.equal(name, "Studio");
  assert.equal(status, "ready");
  const data = { accountId: owner.accountId, id };
  await call(grant, { bearer: bob.access_token, data, status: 403 });
  await call(
    `/user_management/sessions/logout?session_id=${decodeJwt(bob.access_token).sid}`
  );
  await call(machines, { bearer: bob.access_token, status: 401 });
  for (const action of ["headless", "sleeping", "starting", "unavailable"]) {
    // biome-ignore lint/performance/noAwaitInLoops: The same desktop visits each state in order.
    await command(action);
    assert.equal((await list(alice.access_token)).machines[0].status, action);
  }
  await command("busy");
  assert.equal(
    (await list(alice.access_token)).machines[0].status,
    "unavailable"
  );
  await command("expire");
  assert.equal((await list(alice.access_token)).subscribed, false);
  await command("restore");
  const issue = async (bearer: string) =>
    JSON.parse((await call(grant, { bearer, data })).text).grant;
  const open = async () => {
    const socket = new WebSocket(`wss://127.0.0.1:${port}/api/desktop/stream`, {
      ca,
      headers: { authorization: `Bearer ${await issue(alice.access_token)}` },
    });
    t.after(() => socket.terminate());
    assert.equal(
      (await once(socket, "message"))[0].toString(),
      "RFB 003.008\n"
    );
    return socket;
  };
  await command("inactive");
  await assert.rejects(open(), /Unexpected server response: 409/u);
  await command("ready");
  const interrupted = once(await open(), "close");
  await command("interrupt");
  await interrupted;
  const socket = await open();
  const refresh = {
    ...client,
    grant_type: "refresh_token",
    refresh_token: alice.refresh_token,
  };
  const next = JSON.parse((await call(authenticate, { data: refresh })).text);
  await call(authenticate, { data: refresh, status: 400 });
  socket.send(JSON.stringify({ grant: await issue(next.access_token) }));
  await until(() => stats().renewals === 1);
  socket.send(Buffer.from("input"));
  assert.equal((await once(socket, "message"))[0].toString(), "input");
  const closed = once(socket, "close");
  await command("revoke");
  await call(machines, { bearer: next.access_token, status: 401 });
  await call(authenticate, {
    data: { ...refresh, refresh_token: next.refresh_token },
    status: 400,
  });
  await closed;
  await until(() => stats().activeStreams === 0);
  child.kill();
  assert.equal((await exit)[0], 0);
  assert.ok(!(existsSync(ready) || existsSync(key)));
  const report = stats();
  assert.ok(Object.values(report).every(Number.isInteger));
  assert.equal(report.signins, 2);
  assert.equal(report.logouts, 1);
  assert.equal(report.refreshes, 1);
  assert.equal(report.upstreamMessages, 1);
  assert.equal(report.downstreamMessages, 3);
  assert.equal(report.streams, 2);
  assert.equal(child.stdout.readableLength + child.stderr.readableLength, 0);
});
