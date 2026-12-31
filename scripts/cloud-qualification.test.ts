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

const database = process.env.COVEN_DESKTOP_TEST_DB === "1";
const random = () => randomBytes(32).toString("base64url");
const authorize = "/user_management/authorize";
const authenticate = "/user_management/authenticate";
const machines = "/api/desktop/machines";
const grant = "/api/desktop/grant";
const client = { client_id: "client_test" };

async function until(ok: () => boolean) {
  const deadline = Date.now() + (database ? 180_000 : 15_000);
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
  timeout: database ? 240_000 : 45_000,
}, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "desktop-test-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const ca = certificates(dir);
  async function endpoint(file: string, message: string) {
    const path = `/${randomBytes(32).toString("hex")}`;
    const upstream = new WebSocketServer({ host: "127.0.0.1", path, port: 0 });
    t.after(() => {
      for (const peer of upstream.clients) {
        peer.terminate();
      }
      upstream.close();
    });
    upstream.on("connection", (peer) => {
      peer.send(Buffer.from(message));
      peer.on("message", (bytes) => peer.send(bytes));
    });
    await once(upstream, "listening");
    const server = upstream.address();
    assert.ok(server && typeof server !== "string");
    writeFileSync(
      join(dir, file),
      JSON.stringify({ path, port: server.port }),
      { mode: 0o600 }
    );
  }
  await endpoint("desktop.json", "RFB 003.008\n");
  if (database) {
    await endpoint("lab.json", "Lab");
  }
  const args = [
    "--import",
    "tsx",
    "--conditions=react-server",
    "scripts/fixtures/cloud-qualification.ts",
    "--local-qualification",
    dir,
    ...(database ? ["--database"] : []),
  ];
  const refused = spawnSync(process.execPath, args, {
    env: { NODE_ENV: "production", PATH: process.env.PATH },
    timeout: 10_000,
  });
  assert.equal(refused.status, 1);
  assert.ok(!existsSync(join(dir, "browser.key")));
  const child = spawn(process.execPath, args, {
    env: {
      DOCKER_CONFIG:
        process.env.DOCKER_CONFIG ?? join(process.env.HOME ?? "", ".docker"),
      DOCKER_CONTEXT: process.env.DOCKER_CONTEXT,
      DOCKER_HOST: process.env.DOCKER_HOST,
      HOME: dir,
      NODE_ENV: "test",
      PATH: process.env.PATH,
    },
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
  const data = {
    accountId: owner.accountId,
    generation: 1,
    id,
    permission: "view",
  };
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
  const open = async (ticket?: string, greeting = "RFB 003.008\n") => {
    const socket = new WebSocket(`wss://127.0.0.1:${port}/api/desktop/stream`, {
      ca,
      headers: {
        authorization: `Bearer ${ticket ?? (await issue(alice.access_token))}`,
      },
    });
    t.after(() => socket.terminate());
    assert.equal((await once(socket, "message"))[0].toString(), greeting);
    return socket;
  };
  if (database) {
    assert.ok(stats().migrations > 0);
    await command("ready");
    const second = await signIn("second");
    const lab = await list(second.access_token);
    const former = await list((await signIn("revoked")).access_token);
    assert.ok(!former.subscribed && former.machines.length === 0);
    assert.ok(lab.subscribed && lab.accountId !== owner.accountId);
    assert.equal(lab.machines.length, 1);
    assert.equal(owner.machines.length, 1);
    assert.equal(lab.machines[0].name, "Lab");
    assert.notEqual(lab.machines[0].id, id);
    await call(grant, {
      bearer: second.access_token,
      data: { accountId: lab.accountId, generation: 1, id, permission: "view" },
      status: 403,
    });
    await call(grant, {
      bearer: alice.access_token,
      data: {
        accountId: owner.accountId,
        generation: 1,
        id: lab.machines[0].id,
        permission: "view",
      },
      status: 403,
    });
    const labTicket = JSON.parse(
      (
        await call(grant, {
          bearer: second.access_token,
          data: {
            accountId: lab.accountId,
            generation: 1,
            id: lab.machines[0].id,
            permission: "view",
          },
        })
      ).text
    ).grant;
    const labSocket = await open(labTicket, "Lab");
    labSocket.close();
    await once(labSocket, "close");
    const prior = await issue(alice.access_token);
    await command("expire");
    await command("restore");
    await assert.rejects(open(prior), /403/u);
    const stale = await issue(alice.access_token);
    await command("generation");
    await assert.rejects(open(stale), /403/u);
    await command("ready");
    await assert.rejects(open(stale), /401/u);
    await command("excess");
    await call(machines, { bearer: alice.access_token, status: 503 });
    await command("restrict");
    await command("deny");
    await call(machines, { bearer: alice.access_token, status: 503 });
    await command("allow");
    const unavailable = await issue(alice.access_token);
    await command("outage");
    await call(machines, { bearer: alice.access_token, status: 503 });
    await assert.rejects(open(unavailable), /503/u);
    await command("recover");
    await assert.rejects(open(unavailable), /401/u);
  }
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
  await until(() => {
    const snapshot = stats();
    return (
      snapshot.activeStreams === 0 &&
      snapshot.activeControllers === 0 &&
      snapshot.activeDownstreams === 0 &&
      snapshot.activeUpstreams === 0 &&
      snapshot.pendingStreams === 0
    );
  });
  child.kill();
  assert.equal((await exit)[0], 0);
  assert.ok(!(existsSync(ready) || existsSync(key)));
  const report = stats();
  assert.ok(Object.values(report).every(Number.isInteger));
  assert.equal(report.signins, database ? 4 : 2);
  assert.equal(report.logouts, 1);
  assert.equal(report.refreshes, 1);
  assert.equal(report.upstreamMessages, 1);
  assert.equal(report.downstreamMessages, database ? 4 : 3);
  assert.equal(report.streams, database ? 3 : 2);
  assert.equal(child.stdout.readableLength + child.stderr.readableLength, 0);
});
