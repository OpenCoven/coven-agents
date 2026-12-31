// Isolated QA only. Terminate TLS here and dispatch HTTP requests and upgrades
// to the unmodified single-process gateway, without a second HTTP listener.
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  existsSync,
  lstatSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:https";
import { isAbsolute, join } from "node:path";
import WebSocket from "ws";
import { z } from "zod";
import { DesktopAccess, type DesktopLease } from "@/lib/desktop/access";
import { desktopGateway } from "@/lib/desktop/gateway";
import {
  daytonaSandboxLabels,
  daytonaSandboxName,
} from "@/lib/runner/daytona/names";
import {
  DAYTONA_CREDENTIAL_BOUNDARY_VERSION,
  daytonaSandboxConfiguration,
} from "@/lib/runner/daytona/sandbox";
import { tenantForUser } from "@/lib/session";
import { disposableDatabase } from "./cloud-database";
import { localIdentity, subscriber, users } from "./cloud-identity";

const lifetime = 12 * 60 * 60 * 1000;
const status = {
  busy: "started",
  generation: "started",
  headless: "started",
  inactive: "started",
  ready: "started",
  sleeping: "stopped",
  starting: "starting",
  unavailable: "unknown",
} as const;
const desktop = z.strictObject({
  path: z.string().regex(/^\/[a-f0-9]{32,128}$/u),
  port: z.number().int().min(1024).max(65_535),
});
const snapshot = "coven-agents-copilot-4";
const counters = {
  commands: 0,
  downstreamMessages: 0,
  grants: 0,
  lists: 0,
  renewals: 0,
  streams: 0,
  upstreamMessages: 0,
};
const streams = new Set<WebSocket>();

class ObservedAccess extends DesktopAccess {
  override async redeem(grant: string, current?: DesktopLease) {
    const result = await super.redeem(grant, current);
    if (current) {
      counters.renewals += 1;
    }
    return result;
  }
}

type Send = Parameters<WebSocket["send"]>;
class ObservedSocket extends WebSocket {
  override send(
    data: Send[0],
    options?: Send[1] | Send[2],
    callback?: Send[2]
  ) {
    counters.upstreamMessages += 1;
    if (typeof options === "function") {
      super.send(data, options);
    } else {
      super.send(data, options ?? {}, callback);
    }
  }
}

function connect(target: string) {
  const socket = new ObservedSocket(target, {
    followRedirects: false,
    handshakeTimeout: 8000,
    maxPayload: 4 * 1024 * 1024,
    perMessageDeflate: false,
  });
  socket.on("open", () => {
    streams.add(socket);
    counters.streams += 1;
  });
  socket.on("message", () => {
    counters.downstreamMessages += 1;
  });
  socket.on("close", () => streams.delete(socket));
  return socket;
}

function read(path: string, privateFile = true) {
  const stat = lstatSync(path);
  if (
    !stat.isFile() ||
    stat.uid !== process.getuid?.() ||
    stat.nlink !== 1 ||
    (privateFile && (stat.mode & 0o777) !== 0o600) ||
    stat.size > 16_384
  ) {
    throw new Error("Unsafe input");
  }
  return readFileSync(path, "utf8");
}

function publish(path: string, text: string) {
  writeFileSync(`${path}.tmp`, text, { flag: "wx", mode: 0o600 });
  renameSync(`${path}.tmp`, path);
}

async function run() {
  const [flag, directory, mode] = process.argv.slice(2);
  const database = mode === "--database";
  if (
    flag !== "--local-qualification" ||
    process.argv.length !== (database ? 5 : 4) ||
    process.env.NODE_ENV === "production" ||
    !isAbsolute(directory)
  ) {
    throw new Error("Local QA only");
  }
  const stat = lstatSync(directory);
  if (
    !stat.isDirectory() ||
    stat.uid !== process.getuid?.() ||
    (stat.mode & 0o777) !== 0o700
  ) {
    throw new Error("Private directory required");
  }
  const ready = join(directory, "ready.json");
  const keyFile = join(directory, "browser.key");
  const command = join(directory, "command.json");
  const stats = join(directory, "stats.json");
  if ([ready, keyFile, command, stats].some((file) => existsSync(file))) {
    throw new Error("Fresh directory required");
  }
  const endpoint = (file: string) =>
    desktop.parse(JSON.parse(read(join(directory, file))));
  const first = endpoint("desktop.json");
  const second = database ? endpoint("lab.json") : undefined;
  if (database) {
    process.env.DESKTOP_ENABLED = "1";
  }
  const db = database ? await disposableDatabase() : undefined;
  const until = Date.now() + lifetime;
  const browserKey = randomBytes(32).toString("base64url");
  const identity = await localIdentity(until, browserKey);
  const studio = db?.studio ?? {
    id: randomUUID(),
    sandboxId: randomUUID(),
    tenant: tenantForUser(subscriber.account),
  };

  let subscribed = true;
  let state: keyof typeof status = "ready";
  const runnerPolicy = daytonaSandboxConfiguration({
    DAYTONA_API_KEY: "fixture",
    DAYTONA_DOMAIN_ALLOW_LIST: "example.invalid",
    DAYTONA_SNAPSHOT: snapshot,
    NODE_ENV: "test",
  });
  const access = new ObservedAccess({
    ...(db?.desktopReaders ?? {
      accounts: (email) =>
        Promise.resolve(
          users
            .filter((u) => u.email === email)
            .map((u) => ({
              authVersion: 1,
              emailVerified: true,
              id: u.account,
              subscribedUntil:
                u === subscriber && subscribed ? new Date(until) : null,
            }))
        ),
      agents: (owner, filter) =>
        Promise.resolve(
          owner.tenant === studio.tenant && (!filter || filter === studio.id)
            ? [
                {
                  busy: state === "busy",
                  daytonaSandboxId: studio.sandboxId,
                  desktopState: "reserved",
                  id: studio.id,
                  name: "Studio",
                  pinnedSandboxGeneration: 1,
                  pinnedSandboxId: studio.sandboxId,
                  sandboxGeneration: 1,
                  sandboxLifecycle: "ready",
                  sandboxTrust: "unrestricted",
                  tenant: studio.tenant,
                  warmStatus: "ready",
                },
              ]
            : []
        ),
    }),
    canControl: (account) => users.some((u) => u.account === account),
    permitted: (account) => users.some((u) => u.account === account),
    runnerPolicy,
    sandbox: (requested) => {
      const target = requested === studio.sandboxId ? studio : db?.lab;
      if (!target || target.sandboxId !== requested) {
        throw new Error("Unexpected binding");
      }
      const { tenant, id, sandboxId } = target;
      return Promise.resolve({
        ...runnerPolicy.resources,
        autoArchiveInterval: runnerPolicy.autoArchiveInterval,
        autoDeleteInterval: runnerPolicy.autoDeleteInterval,
        autoPauseInterval: 0,
        autoStopInterval: runnerPolicy.autoStopInterval,
        computerUse: {
          getStatus: () =>
            Promise.resolve({
              status: state === "inactive" ? "stopped" : "running",
            }),
        },
        domainAllowList: runnerPolicy.domainAllowList,
        getSignedPreviewUrl: (port) =>
          Promise.resolve({
            port,
            sandboxId,
            url:
              target === studio
                ? `https://${port}-studio.preview.invalid/`
                : `https://${port}-lab.preview.invalid/`,
          }),
        gpu: 0,
        id: sandboxId,
        labels: {
          ...daytonaSandboxLabels(tenant, id),
          configurationId: runnerPolicy.configurationId ?? "",
          credentialBoundaryVersion: DAYTONA_CREDENTIAL_BOUNDARY_VERSION,
          sandboxGeneration: state === "generation" ? "2" : "1",
        },
        name: daytonaSandboxName(tenant, id),
        networkBlockAll: false,
        public: false,
        snapshot: state === "headless" ? "coven-agents-copilot-3" : snapshot,
        state: status[state],
        target: runnerPolicy.target,
      });
    },
    sessionExpiry: identity.sessionExpiry,
    user: identity.user,
    verify: identity.verify,
  });
  const gateway = desktopGateway(access, "preview.invalid", (url) => {
    const host = url.hostname.replace(/^6081-/u, "6080-");
    const destination =
      host === "6080-studio.preview.invalid"
        ? first
        : host === "6080-lab.preview.invalid"
          ? second
          : undefined;
    if (!destination) {
      throw new Error("Unknown desktop");
    }
    return connect(
      `ws://127.0.0.1:${destination.port}${destination.path}${url.hostname.startsWith("6080-") ? "/control" : ""}`
    );
  });
  const server = createServer(
    {
      cert: read(join(directory, "cert.pem"), false),
      headersTimeout: 5000,
      key: read(join(directory, "key.pem")),
      requestTimeout: 10_000,
    },
    (req, res) => {
      if (req.url?.startsWith("/user_management/")) {
        identity.handle(req, res).catch(() => res.writeHead(400).end());
        return;
      }
      res.on("finish", () => {
        if (res.statusCode === 200 && req.url === "/api/desktop/machines") {
          counters.lists += 1;
        }
        if (res.statusCode === 200 && req.url === "/api/desktop/grant") {
          counters.grants += 1;
        }
      });
      gateway.emit("request", req, res);
    }
  );
  server.maxConnections = 32;
  server.on("upgrade", (req, socket, head) =>
    gateway.emit("upgrade", req, socket, head)
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Missing listener");
  }

  async function apply(action: string) {
    if (db && action === "busy") {
      await db.apply("busy");
    }
    if (
      db &&
      state === "busy" &&
      Object.hasOwn(status, action) &&
      action !== "busy"
    ) {
      await db.apply("idle");
    }
    if (
      db &&
      [
        "expire",
        "restore",
        "outage",
        "recover",
        "deny",
        "allow",
        "excess",
        "restrict",
      ].includes(action)
    ) {
      await db.apply(action);
      counters.commands += 1;
      return;
    }
    switch (action) {
      case "revoke":
        identity.revoke();
        break;
      case "expire":
        subscribed = false;
        break;
      case "restore":
        subscribed = true;
        break;
      case "interrupt":
        for (const socket of streams) {
          socket.terminate();
        }
        break;
      default:
        if (!Object.hasOwn(status, action)) {
          throw new Error("Unexpected command");
        }
        state = action as keyof typeof status;
    }
    counters.commands += 1;
  }
  let previous = "";
  function record() {
    const metrics = gateway.metrics();
    const now = JSON.stringify({
      ...identity.stats,
      migrations: db?.migrations,
      ...counters,
      activeControllers: metrics.controllers,
      activeDownstreams: metrics.active,
      activeStreams: streams.size,
      activeUpstreams: metrics.upstreams,
      pendingStreams: metrics.pending,
    });
    if (now !== previous) {
      publish(stats, now);
      previous = now;
    }
  }
  process.once("exit", () => {
    rmSync(ready, { force: true });
    rmSync(keyFile, { force: true });
    for (const socket of streams) {
      socket.terminate();
    }
    streams.clear();
    record();
  });
  async function stop() {
    server.close();
    for (const socket of streams) {
      socket.terminate();
    }
    await db?.close();
    process.exit(0);
  }
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  setTimeout(stop, lifetime);
  async function poll() {
    const pending = existsSync(command);
    if (pending) {
      await apply(
        z.strictObject({ action: z.string() }).parse(JSON.parse(read(command)))
          .action
      );
    }
    record();
    if (pending) {
      rmSync(command);
    }
    setTimeout(poll, 200);
  }
  setTimeout(poll, 200);
  record();
  writeFileSync(keyFile, browserKey, { flag: "wx", mode: 0o600 });
  publish(ready, JSON.stringify({ port: address.port }));
}

function fail() {
  console.error("Local desktop qualification failed");
  process.exit(1);
}
process.on("uncaughtException", fail);
run().catch(fail);
