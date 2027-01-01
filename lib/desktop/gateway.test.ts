import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import test, { type TestContext } from "node:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import WebSocket, { WebSocketServer } from "ws";
import {
  createWorkOSAccessTokenVerifier,
  WORKOS_ISSUER,
} from "@/lib/auth/workos-access-token";
import {
  daytonaSandboxLabels,
  daytonaSandboxName,
} from "@/lib/runner/daytona/names";
import {
  DAYTONA_CREDENTIAL_BOUNDARY_VERSION,
  daytonaSandboxConfiguration,
} from "@/lib/runner/daytona/sandbox";
import { tenantForUser } from "@/lib/session";
import {
  DesktopAccess,
  type DesktopDependencies,
  preview,
  Refusal,
  workOSSessionExpiry,
} from "./access";
import { desktopGateway } from "./gateway";

const signing = generateKeyPair("RS256");
const clientId = "client_local";
const domain = "preview.invalid";
const signed = `https://6081-opaque.${domain}/`;
const future = () => Date.now() + 600_000;

async function sign(
  sessionId = "session_A",
  expiry = future(),
  subject = "user_A",
  issuer = `${WORKOS_ISSUER}/user_management/${clientId}`
) {
  return new SignJWT({ client_id: clientId, sid: sessionId })
    .setIssuer(issuer)
    .setSubject(subject)
    .setIssuedAt()
    .setExpirationTime(Math.floor(expiry / 1000))
    .setProtectedHeader({ alg: "RS256" })
    .sign((await signing).privateKey);
}

async function fixture() {
  const accountId = randomUUID();
  const id = randomUUID();
  const tenant = tenantForUser(accountId);
  const email = "a@example.invalid";
  const account = {
    authVersion: 1,
    emailVerified: true,
    id: accountId,
    subscribedUntil: new Date(future()),
  };
  const runnerPolicy = daytonaSandboxConfiguration({
    DAYTONA_API_KEY: "fixture",
    DAYTONA_DOMAIN_ALLOW_LIST: "example.invalid",
    DAYTONA_SNAPSHOT: "coven-agents-copilot-4",
    NODE_ENV: "test",
  });
  const sandboxId: string = randomUUID();
  const agent = {
    busy: false,
    daytonaSandboxId: sandboxId,
    desktopState: "reserved" as const,
    id,
    name: "Studio",
    pinnedSandboxGeneration: 1,
    pinnedSandboxId: sandboxId,
    sandboxGeneration: 1,
    sandboxLifecycle: "ready" as const,
    sandboxTrust: "unrestricted" as "unrestricted" | "clean" | "restricted",
    tenant,
    warmStatus: "ready" as const,
  };
  const observed = {
    ...runnerPolicy.resources,
    autoArchiveInterval: runnerPolicy.autoArchiveInterval,
    autoDeleteInterval: runnerPolicy.autoDeleteInterval,
    autoPauseInterval: 0,
    autoStopInterval: runnerPolicy.autoStopInterval,
    computerUse: { getStatus: async () => ({ status: "running" }) },
    domainAllowList: runnerPolicy.domainAllowList,
    getSignedPreviewUrl: (port: number, seconds: number) => {
      assert.equal(port, 6081);
      assert.equal(seconds, 30);
      return Promise.resolve({
        port: 6081,
        sandboxId: agent.daytonaSandboxId,
        url: signed,
      });
    },
    gpu: 0,
    id: agent.daytonaSandboxId,
    labels: {
      ...daytonaSandboxLabels(tenant, id),
      configurationId: runnerPolicy.configurationId ?? "",
      credentialBoundaryVersion: DAYTONA_CREDENTIAL_BOUNDARY_VERSION,
      sandboxGeneration: "1",
    },
    name: daytonaSandboxName(tenant, id),
    networkBlockAll: false,
    public: false,
    snapshot: runnerPolicy.snapshotName,
    state: "started",
    target: String(runnerPolicy.target),
  };
  const keys = createLocalJWKSet({
    keys: [await exportJWK((await signing).publicKey)],
  });
  const deps: DesktopDependencies = {
    accounts: async () => [account],
    agents: async (session, filter) =>
      session.tenant === agent.tenant && (!filter || id === filter)
        ? [agent]
        : [],
    permitted: (value) => value === accountId,
    runnerPolicy,
    sandbox: (key) => {
      assert.equal(key, agent.daytonaSandboxId);
      return Promise.resolve(observed);
    },
    sessionExpiry: async () => future(),
    user: async () => ({ email, kind: "verified" }),
    verify: createWorkOSAccessTokenVerifier(
      { apiKey: "fixture", clientId },
      { issuerMode: "client", keys }
    ),
  };
  const access = new DesktopAccess(deps);
  const auth = (jwt: string) =>
    access.authenticate(
      new Request("https://gateway.invalid/", {
        headers: { authorization: `Bearer ${jwt}` },
      })
    );
  const token = await sign();
  const owner = await auth(token);
  const input = { accountId, generation: 1, id, permission: "view" as const };
  const issue = () => access.issue(owner, input);
  return {
    access,
    account,
    agent,
    auth,
    deps,
    input,
    issue,
    observed,
    owner,
    token,
  };
}

test("verified identity, paid subscription and allowlist precede provider calls", async () => {
  const { access, account, auth, deps, token, input } = await fixture();
  deps.agents = () => {
    throw new Error("forbidden");
  };
  await assert.rejects(auth(await sign("session_A", Date.now() - 500)), {
    status: 401,
  });
  await assert.rejects(auth(`${token}x`), { status: 401 });
  account.subscribedUntil = new Date(0);
  deps.accounts = async () => [
    {
      ...account,
      campaignExpiresAt: new Date(future()),
      campaignGrantedAt: new Date(),
    },
  ];
  const guest = await auth(token);
  assert.deepEqual((await access.list(guest)).machines, []);
  await assert.rejects(access.issue(guest, input), { status: 403 });
  deps.accounts = async () => [account, account];
  await assert.rejects(auth(token), { status: 403 });
  deps.accounts = async () => [account];
  deps.permitted = () => false;
  await assert.rejects(auth(token), { status: 403 });
});

test("client issuer excludes legacy and other clients, legacy requires its own mode", async () => {
  const { auth, token } = await fixture();
  const legacy = await sign("session_A", future(), "user_A", WORKOS_ISSUER);
  await assert.rejects(auth(legacy), Refusal);
  await assert.rejects(
    auth(
      await sign(
        "session_A",
        future(),
        "user_A",
        `${WORKOS_ISSUER}/user_management/client_other`
      )
    ),
    Refusal
  );
  const keys = createLocalJWKSet({
    keys: [await exportJWK((await signing).publicKey)],
  });
  const verify = createWorkOSAccessTokenVerifier(
    { apiKey: "fixture", clientId },
    { issuerMode: "legacy", keys }
  );
  assert.equal((await verify(legacy)).kind, "verified");
  assert.equal((await verify(token)).kind, "rejected");
});

for (const trust of ["clean", "restricted", undefined] as const) {
  test(`missing or non-interactive trust (${trust}) prevents all provider access and invalidates grants`, async () => {
    const { access, agent, owner, issue, deps } = await fixture();
    const current = await access.redeem((await issue()).grant);
    const { grant } = await issue();
    Object.assign(agent, { sandboxTrust: trust });
    deps.sandbox = () => {
      throw new Error("unexpected provider request");
    };
    assert.equal((await access.list(owner)).machines[0].status, "unavailable");
    await assert.rejects(issue(), Refusal);
    await assert.rejects(access.redeem(grant), Refusal);
    await assert.rejects(access.recheck(current.lease), Refusal);
  });
}

test("only a new connection probes Toolbox, never listing, polls, grant creation or renewal", async () => {
  const { access, issue, owner, observed } = await fixture();
  let probes = 0;
  observed.computerUse.getStatus = () => {
    probes += 1;
    return Promise.resolve({ status: "running" });
  };
  await access.list(owner);
  const { grant } = await issue();
  assert.equal(probes, 0);
  const { lease } = await access.redeem(grant);
  assert.equal(probes, 1);
  await access.recheck(lease);
  await access.redeem((await issue()).grant, lease);
  assert.equal(probes, 1);
});

test("ownership requires tenant, durable ID, private provider, generation, desktop and matching account", async () => {
  const { access, agent, input, issue, observed, owner } = await fixture();
  await assert.rejects(
    access.issue(owner, { ...input, accountId: randomUUID() }),
    Refusal
  );
  await assert.rejects(
    access.issue(owner, { ...input, id: agent.daytonaSandboxId }),
    Refusal
  );
  const status = async () => (await access.list(owner)).machines[0].status;
  observed.state = "stopped";
  assert.equal(await status(), "sleeping");
  await assert.rejects(issue(), Refusal);
  observed.state = "starting";
  assert.equal(await status(), "starting");
  observed.state = "started";
  observed.public = true;
  await assert.rejects(issue(), Refusal);
  observed.public = false;
  observed.computerUse.getStatus = async () => ({ status: "inactive" });
  assert.equal(await status(), "ready");
  await assert.rejects(access.redeem((await issue()).grant), Refusal);
  observed.computerUse.getStatus = async () => ({ status: "active" });
  observed.labels.sandboxGeneration = "5";
  await assert.rejects(issue(), Refusal);
  observed.labels.sandboxGeneration = "1";
  observed.id = randomUUID();
  await assert.rejects(issue(), Refusal);
  agent.tenant = tenantForUser(randomUUID());
  assert.deepEqual((await access.list(owner)).machines, []);
  await assert.rejects(issue(), Refusal);
});

test("another paid subscriber cannot see, claim or renew the first subscriber's machine", async () => {
  const a = await fixture();
  const b = await fixture();
  a.deps.user = async (userId) => ({
    email: userId === "user_A" ? a.owner.email : "b@example.invalid",
    kind: "verified",
  });
  a.deps.accounts = async (email) =>
    email === a.owner.email ? [a.account] : [b.account];
  a.deps.permitted = () => true;
  a.deps.agents = async (session) =>
    [a.agent, b.agent].filter((agent) => agent.tenant === session.tenant);
  a.deps.sandbox = async (id) =>
    id === a.observed.id ? a.observed : b.observed;
  const ownerB = await a.auth(await sign("session_B", future(), "user_B"));
  assert.deepEqual(
    (await a.access.list(ownerB)).machines.map((row) => row.id),
    [b.input.id]
  );
  await assert.rejects(a.access.issue(ownerB, a.input), Refusal);
  await assert.rejects(
    a.access.issue(ownerB, { ...b.input, id: a.input.id }),
    Refusal
  );
  const { lease } = await a.access.redeem((await a.issue()).grant);
  const other = await a.access.issue(ownerB, b.input);
  await assert.rejects(a.access.redeem(other.grant, lease), Refusal);
  a.deps.accounts = async () => [b.account];
  await assert.rejects(a.access.recheck(lease), Refusal);
});

test("grants are single-use, expire, and cannot renew across sessions or replacement desktops", async (t) => {
  const { access, agent, auth, input, issue, observed } = await fixture();
  const { grant } = await issue();
  const first = access.redeem(grant);
  await assert.rejects(access.redeem(grant), Refusal);
  const { lease } = await first;
  const other = await access.issue(await auth(await sign("session_B")), input);
  await assert.rejects(access.redeem(other.grant, lease), Refusal);
  agent.sandboxGeneration += 1;
  observed.labels.sandboxGeneration = "3";
  await assert.rejects(access.recheck(lease), Refusal);
  agent.sandboxGeneration -= 1;
  observed.labels.sandboxGeneration = "1";
  const stale = await issue();
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(stale.expiresAt) });
  await assert.rejects(access.redeem(stale.grant), Refusal);
});

test("live session lookup rejects another user, revoked and missing sessions", async () => {
  const row = {
    expires_at: new Date(future()).toISOString(),
    id: "session_A",
    status: "active",
    user_id: "user_A",
  };
  const request = async () => Response.json({ data: [row] });
  const expiry = () =>
    workOSSessionExpiry("fixture", "user_A", "session_A", request);
  assert.equal(await expiry(), Date.parse(row.expires_at));
  row.user_id = "user_B";
  assert.equal(await expiry(), 0);
  row.user_id = "user_A";
  row.status = "revoked";
  assert.equal(await expiry(), 0);
  row.status = "active";
  row.id = "session_B";
  assert.equal(await expiry(), 0);
});

test("signed preview only connects to the configured TLS domain and desktop port", async () => {
  const { observed } = await fixture();
  assert.equal(
    (await preview(observed, domain)).href,
    `wss://6081-opaque.${domain}/websockify`
  );
  await Promise.all(
    [
      signed.replace("https", "http"),
      signed.replace("6081", "2280"),
      `${signed}anything`,
      signed.replace(domain, `${domain}.invalid`),
    ].map((url) =>
      assert.rejects(
        preview(
          {
            ...observed,
            getSignedPreviewUrl: () =>
              Promise.resolve({ port: 6081, sandboxId: observed.id, url }),
          },
          domain
        ),
        Refusal
      )
    )
  );
});

async function loopback(
  t: TestContext,
  observe?: (peer: WebSocket) => void,
  silent?: "client" | "upstream"
) {
  const f = await fixture();
  const upstream = new WebSocketServer({
    autoPong: silent !== "upstream",
    host: "127.0.0.1",
    port: 0,
  });
  await once(upstream, "listening");
  const addr = upstream.address();
  assert.ok(addr && typeof addr === "object");
  upstream.on("connection", (peer) =>
    peer.on("message", (data, binary) => {
      assert.ok(binary);
      peer.send(data);
    })
  );
  const server = desktopGateway(
    f.access,
    domain,
    (url) => {
      assert.equal(url.pathname, "/websockify");
      const peer = new WebSocket(`ws://127.0.0.1:${addr.port}`);
      observe?.(peer);
      return peer;
    },
    300
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    for (const peer of upstream.clients) {
      peer.terminate();
    }
    upstream.close();
    server.close();
    server.closeAllConnections();
  });
  const local = server.address();
  assert.ok(local && typeof local === "object");
  const origin = `127.0.0.1:${local.port}/api/desktop`;
  const headers = {
    authorization: `Bearer ${f.token}`,
    "Content-Type": "application/json",
  };
  const api = (path: string, input?: unknown) =>
    fetch(`http://${origin}/${path}`, {
      body: JSON.stringify(input),
      headers,
      method: input ? "POST" : "GET",
    });
  const open = (grant: string) =>
    new WebSocket(`ws://${origin}/stream`, {
      autoPong: silent !== "client",
      headers: { authorization: `Bearer ${grant}` },
    });
  return { ...f, api, open, server, upstream };
}

test("HTTP surface strips provider data, rejects extra fields and never accepts cookies", async (t) => {
  const { api, input, owner } = await loopback(t);
  const list = await api("machines");
  assert.equal(list.headers.get("cache-control"), "no-store");
  assert.deepEqual(await list.json(), {
    accountId: input.accountId,
    email: owner.email,
    machines: [
      {
        canControl: false,
        generation: 1,
        id: input.id,
        name: "Studio",
        status: "ready",
      },
    ],
    subscribed: true,
  });
  assert.equal(
    (await fetch(list.url, { headers: { cookie: "login=fixture" } })).status,
    401
  );
  assert.equal(
    (await api("grant", { ...input, sandboxId: randomUUID() })).status,
    400
  );
  const response = await api("grant", input);
  assert.deepEqual(Object.keys(await response.json()).sort(), [
    "expiresAt",
    "grant",
    "permission",
  ]);
});

for (const reason of [
  "logout",
  "subscription",
  "version",
  "unavailable",
  "busy",
  "stopped",
  "profile change",
  "network drift",
  "client",
]) {
  test(`binary relay renews, refuses replay, closes both sides on ${reason}`, {
    timeout: 12_000,
  }, async (t) => {
    const { account, agent, observed, deps, open, issue, upstream } =
      await loopback(t);
    const connected = once(upstream, "connection");
    const { grant } = await issue();
    const socket = open(grant);
    await once(socket, "open");
    const [peer] = await connected;
    const upstreamClosed = once(peer, "close");
    const closed = once(socket, "close");
    await assert.rejects(once(open(grant), "open"), /401/);
    const data = Buffer.from("RFB 003.008\n");
    socket.send(JSON.stringify({ grant: (await issue()).grant }));
    socket.send(data);
    const [reply] = await once(socket, "message");
    assert.deepEqual(reply, data);
    if (reason === "logout") {
      deps.sessionExpiry = async () => 0;
    }
    if (reason === "subscription") {
      account.subscribedUntil = new Date(0);
    }
    if (reason === "version") {
      account.authVersion += 1;
    }
    if (reason === "unavailable") {
      deps.accounts = () => {
        throw new Error("offline");
      };
    }
    if (reason === "busy") {
      agent.busy = true;
    }
    if (reason === "stopped") {
      observed.state = "stopped";
    }
    if (reason === "profile change") {
      observed.snapshot = "coven-agents-copilot-3";
    }
    if (reason === "network drift") {
      observed.domainAllowList = "drift.invalid";
    }
    if (reason === "client") {
      socket.close();
    }
    await Promise.all([closed, upstreamClosed]);
  });
}

for (const phase of ["authorization", "preview"]) {
  test(`upgrade refuses a late ${phase} response even before timers run`, async (t) => {
    const { deps, issue, observed, open, upstream, account } =
      await loopback(t);
    const { grant } = await issue();
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    let previews = 0;
    const delay = () => t.mock.timers.tick(601);
    deps.accounts = () => {
      if (phase === "authorization") {
        delay();
      }
      return Promise.resolve([account]);
    };
    observed.getSignedPreviewUrl = () => {
      previews += 1;
      if (phase === "preview") {
        delay();
      }
      return Promise.resolve({
        port: 6081,
        sandboxId: observed.id,
        url: signed,
      });
    };
    await assert.rejects(once(open(grant), "open"), /503/);
    assert.equal(previews, phase === "authorization" ? 0 : 1);
    assert.equal(upstream.clients.size, 0);
  });
}

test("a stalled upgrade times out and a late provider resolution cannot dial upstream", {
  timeout: 5000,
}, async (t) => {
  const { issue, observed, open, upstream } = await loopback(t);
  const { grant } = await issue();
  const held = Promise.withResolvers<{
    port: number;
    sandboxId: string;
    url: string;
  }>();
  observed.getSignedPreviewUrl = () => held.promise;
  await assert.rejects(once(open(grant), "open"), /503/);
  held.resolve({ port: 6081, sandboxId: observed.id, url: signed });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(upstream.clients.size, 0);
});

test("only idle, approved, private graphical snapshots can open and keep a lease", async () => {
  const { access, deps, agent, issue, observed, owner } = await fixture();
  const status = async () => (await access.list(owner)).machines[0].status;
  const { lease } = await access.redeem((await issue()).grant);
  observed.snapshot = "coven-agents-copilot-3";
  assert.equal(await status(), "headless");
  await assert.rejects(issue(), Refusal);
  await assert.rejects(access.recheck(lease), Refusal);
  observed.snapshot = "";
  assert.equal(await status(), "unavailable");
  observed.snapshot = deps.runnerPolicy.snapshotName;
  observed.target = "eu";
  await assert.rejects(issue(), Refusal);
  observed.target = "us";
  const original = observed.labels.configurationId;
  observed.labels.configurationId = "unknown";
  await assert.rejects(issue(), Refusal);
  observed.labels.configurationId = original;
  assert.equal(await status(), "ready");
  Object.assign(observed, { desiredState: "stopped" });
  assert.equal(await status(), "unavailable");
  Object.assign(observed, { desiredState: "started" });
  agent.busy = true;
  let lookups = 0;
  deps.sandbox = () => {
    lookups += 1;
    return Promise.resolve(observed);
  };
  assert.equal(await status(), "unavailable");
  await assert.rejects(access.recheck(lease), Refusal);
  await assert.rejects(issue(), Refusal);
  assert.equal(lookups, 0);
});

test("ended or impersonated live sessions are refused even when marked active", async () => {
  const row = {
    expires_at: new Date(future()).toISOString(),
    id: "session_A",
    status: "active",
    user_id: "user_A",
  };
  await Promise.all(
    [{ ended_at: new Date().toISOString() }, { impersonator: {} }].map(
      async (extra) => {
        const request = async () =>
          Response.json({ data: [{ ...row, ...extra }] });
        assert.equal(
          await workOSSessionExpiry("fixture", "user_A", "session_A", request),
          0
        );
      }
    )
  );
});

test("stream refusal distinguishes an inactive desktop from an outage and recovers on a new grant", async (t) => {
  const { issue, observed, open, upstream } = await loopback(t);
  observed.computerUse.getStatus = async () => ({ status: "inactive" });
  const { grant } = await issue();
  await assert.rejects(once(open(grant), "open"), /409/);
  await assert.rejects(once(open(grant), "open"), /401/);
  observed.computerUse.getStatus = () => Promise.reject(new Error("sensitive"));
  await assert.rejects(once(open((await issue()).grant), "open"), /503/);
  assert.equal(upstream.clients.size, 0);
  observed.computerUse.getStatus = async () => ({ status: "running" });
  const socket = open((await issue()).grant);
  await once(socket, "open");
  socket.terminate();
});

test("policy drift and missing desktop reservations refuse grants", async () => {
  const { agent, issue, observed } = await fixture();
  const original = { ...observed };
  const check = async (change: Record<string, unknown>) => {
    const fields = Object.keys(change);
    Object.assign(observed, change);
    await assert.rejects(issue(), Refusal);
    for (const field of fields) {
      Reflect.deleteProperty(observed, field);
    }
    Object.assign(observed, original);
  };
  for (const change of [
    { domainAllowList: "other.invalid" },
    { autoStopInterval: 1 },
    { cpu: 16 },
    { gpu: 1 },
    { volumes: [{}] },
    { networkAllowList: "all" },
    { outboundProxyUrl: "https://invalid" },
    { autoDestroyAt: new Date() },
  ]) {
    // biome-ignore lint/performance/noAwaitInLoops: Each drift changes the same observed provider record.
    await check(change);
  }
  await issue();
  Object.assign(agent, { desktopState: "fresh" });
  await assert.rejects(issue(), Refusal);
  Object.assign(agent, {
    desktopState: "reserved",
    pinnedSandboxGeneration: null,
    pinnedSandboxId: null,
  });
  await assert.rejects(issue(), Refusal);
});

test("even a valid signed URL needs the exact provider sandbox ID and numeric port", async () => {
  const { observed } = await fixture();
  const good = { port: 6081, sandboxId: observed.id, url: signed };
  await Promise.all(
    [
      { sandboxId: undefined },
      { sandboxId: "other" },
      { port: undefined },
      { port: 5900 },
      { port: "6081" },
    ].map((change) =>
      assert.rejects(
        preview(
          {
            ...observed,
            getSignedPreviewUrl: () =>
              Promise.resolve({ ...good, ...change } as typeof good),
          },
          domain
        ),
        Refusal
      )
    )
  );
});

test("drain blocks new admissions, expires upgraded sockets and releases both peers", async (t) => {
  const { issue, server, open, upstream } = await loopback(t);
  const connected = once(upstream, "connection");
  const socket = open((await issue()).grant);
  await once(socket, "open");
  const [peer] = await connected;
  const closed = Promise.all([once(peer, "close"), once(socket, "close")]);
  assert.deepEqual(server.metrics(), {
    active: 1,
    controllers: 0,
    draining: false,
    opened: 1,
    pending: 0,
    refusals: 0,
    requests: 0,
    upstreams: 1,
  });
  const drained = server.drain(100);
  assert.ok(server.metrics().draining);
  assert.equal(server.listening, false);
  assert.equal(socket.readyState, WebSocket.OPEN);
  await drained;
  assert.equal(server.metrics().upstreams, 0);
  await closed;
  assert.equal(server.metrics().active, 0);
});

test("drain during authorization never opens the provider socket", async (t) => {
  const { deps, issue, open, server, upstream } = await loopback(t);
  const { grant } = await issue();
  const admitted = Promise.withResolvers<void>();
  const held = Promise.withResolvers<number>();
  deps.sessionExpiry = () => {
    admitted.resolve();
    return held.promise;
  };
  const refused = assert.rejects(once(open(grant), "open"), /503/u);
  await admitted.promise;
  assert.equal(server.metrics().pending, 1);
  const drained = server.drain();
  held.resolve(Date.now() + 60_000);
  await Promise.all([refused, drained]);
  assert.equal(upstream.clients.size, 0);
  assert.equal(server.metrics().opened, 0);
  assert.equal(server.metrics().pending, 0);
});

test("shutdown bounds a stalled authorization even if the provider never settles", {
  timeout: 3000,
}, async (t) => {
  const { deps, issue, open, server } = await loopback(t);
  const { grant } = await issue();
  const admitted = Promise.withResolvers<void>();
  deps.sessionExpiry = () => {
    admitted.resolve();
    return Promise.withResolvers<number>().promise;
  };
  const refused = assert.rejects(
    once(open(grant), "open"),
    /hang up|reset|closed/iu
  );
  await admitted.promise;
  await server.drain(25);
  await refused;
  assert.equal(server.metrics().pending, 0);
  assert.equal(server.metrics().opened, 0);
});

for (const silent of ["client", "upstream"] as const) {
  test(`missing ${silent} heartbeat closes both peers during valid authorization`, {
    timeout: 5000,
  }, async (t) => {
    const { issue, server, open, upstream } = await loopback(
      t,
      undefined,
      silent
    );
    const connected = once(upstream, "connection");
    const socket = open((await issue()).grant);
    const [peer] = await connected;
    const ping = once(silent === "client" ? socket : peer, "ping");
    await Promise.all([ping, once(socket, "close"), once(peer, "close")]);
    await t.waitFor(() => {
      assert.equal(server.metrics().active, 0);
      assert.equal(server.metrics().upstreams, 0);
    });
  });
}

test("grant endpoint rejects missing or malformed permission and generation payloads", async (t) => {
  const { api, input } = await loopback(t);
  for (const body of [
    { accountId: input.accountId, id: input.id },
    { accountId: input.accountId, generation: 1, id: input.id },
    { accountId: input.accountId, id: input.id, permission: "view" },
    { ...input, generation: 0 },
    { ...input, generation: -1 },
    { ...input, generation: 1.5 },
    { ...input, permission: "admin" },
    { ...input, permission: "" },
    { ...input, extra: "unexpected" },
  ]) {
    // biome-ignore lint/performance/noAwaitInLoops: Sequential assertions against one loopback server.
    const response = await api("grant", body);
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: "desktop_unavailable" });
  }
});

test("control needs fresh authorization, a matching generation and a separate endpoint", async () => {
  const { access, deps, input, owner, observed, issue } = await fixture();
  const request = () =>
    access.issue(owner, { ...input, permission: "control" });
  await assert.rejects(request(), Refusal);
  deps.canControl = () => true;
  await assert.rejects(
    access.issue(owner, { ...input, generation: 2, permission: "control" }),
    Refusal
  );
  const view = await access.redeem((await issue()).grant);
  assert.equal(view.lease.permission, "view");
  await assert.rejects(
    access.redeem((await request()).grant, view.lease),
    Refusal
  );
  const interactive = await access.redeem((await request()).grant);
  assert.equal(interactive.lease.permission, "control");
  await assert.rejects(
    access.redeem((await issue()).grant, interactive.lease),
    Refusal
  );
  const url = await preview(
    {
      ...observed,
      getSignedPreviewUrl: async (port) => ({
        port,
        sandboxId: observed.id,
        url: signed.replace("6081", String(port)),
      }),
    },
    domain,
    interactive.lease.permission
  );
  assert.equal(url.hostname, "6080-opaque.preview.invalid");
  deps.canControl = () => false;
  await assert.rejects(access.recheck(interactive.lease), Refusal);
  await access.recheck(view.lease);
});

test("only one controller may attach and active revocation closes it", async (t) => {
  const { api, input, owner, deps, open, observed, server, upstream } =
    await loopback(t);
  const control = { ...input, permission: "control" };
  assert.equal((await api("grant", control)).status, 403);
  deps.canControl = (id) => id === owner.accountId;
  assert.equal(
    (await (await api("machines")).json()).machines[0].canControl,
    true
  );
  observed.getSignedPreviewUrl = (port: number) =>
    Promise.resolve({
      port,
      sandboxId: observed.id,
      url: signed.replace("6081", String(port)),
    });
  const attach = async (body: unknown = control) =>
    open((await (await api("grant", body)).json()).grant);
  const first = await attach();
  await once(first, "open");
  const second = await attach();
  await assert.rejects(once(second, "open"), /409/u);
  assert.equal(server.metrics().active, 1);
  assert.equal(server.metrics().controllers, 1);
  const viewer = await attach(input);
  await once(viewer, "open");
  assert.equal(server.metrics().active, 2);
  assert.equal(server.metrics().controllers, 1);
  const [peer] = upstream.clients;
  assert.ok(peer);
  const closed = Promise.all([once(first, "close"), once(peer, "close")]);
  deps.canControl = () => false;
  await closed;
  await t.waitFor(() => {
    assert.equal(server.metrics().controllers, 0);
    assert.equal(server.metrics().active, 1);
  });
  viewer.close();
  await once(viewer, "close");
  await t.waitFor(() => assert.equal(server.metrics().active, 0), {
    timeout: 1000,
  });
});

test("a closing upstream holds controller admission through the last socket close", {
  timeout: 5000,
}, async (t) => {
  const closing = Promise.withResolvers<void>();
  let finish: (() => void) | undefined;
  const { access, input, owner, deps, open, observed, server, upstream } =
    await loopback(t, (peer) => {
      const terminate = peer.terminate.bind(peer);
      const held = t.mock.method(peer, "terminate", () => closing.resolve());
      finish = () => {
        held.mock.restore();
        terminate();
      };
    });
  t.after(() => finish?.());
  deps.canControl = () => true;
  observed.getSignedPreviewUrl = (port: number) =>
    Promise.resolve({
      port,
      sandboxId: observed.id,
      url: signed.replace("6081", String(port)),
    });
  const attach = async () =>
    open(
      (await access.issue(owner, { ...input, permission: "control" })).grant
    );
  const connected = once(upstream, "connection");
  const first = await attach();
  await Promise.all([once(first, "open"), connected]);
  first.terminate();
  await closing.promise;
  assert.equal(server.metrics().active, 0);
  assert.equal(server.metrics().upstreams, 1);
  assert.equal(server.metrics().controllers, 1);
  await assert.rejects(once(await attach(), "open"), /409/u);
  const drained = server.drain(0);
  assert.ok(finish);
  finish();
  finish = undefined;
  await drained;
  assert.equal(server.metrics().controllers, 0);
  assert.equal(server.metrics().upstreams, 0);
});

test("elapsed subscriber deadline closes a live stream without a revoke command", {
  timeout: 5000,
}, async (t) => {
  const { account, issue, open, upstream } = await loopback(t);
  const expires = Date.now() + 1200;
  account.subscribedUntil = new Date(expires);
  const connected = once(upstream, "connection");
  const socket = open((await issue()).grant);
  const [peer] = await connected;
  await Promise.all([once(socket, "close"), once(peer, "close")]);
  assert.ok(Date.now() >= expires && Date.now() - expires < 2000);
});

test("revoked or expired control grants fail closed without opening an upstream stream", async (t) => {
  const { access, account, deps, input, observed, open, owner, upstream } =
    await loopback(t);
  deps.canControl = (id) => id === owner.accountId;
  observed.getSignedPreviewUrl = (port: number) =>
    Promise.resolve({
      port,
      sandboxId: observed.id,
      url: signed.replace("6081", String(port)),
    });
  const controlInput = { ...input, permission: "control" as const };

  const revokedControl = await access.issue(owner, controlInput);
  deps.canControl = () => false;
  await assert.rejects(once(open(revokedControl.grant), "open"), /403/u);
  await assert.rejects(once(open(revokedControl.grant), "open"), /401/u);
  assert.equal(upstream.clients.size, 0);

  deps.canControl = (id) => id === owner.accountId;
  const bumpedVersion = await access.issue(owner, controlInput);
  account.authVersion += 1;
  await assert.rejects(once(open(bumpedVersion.grant), "open"), /403/u);
  assert.equal(upstream.clients.size, 0);

  const staleControl = await access.issue(
    await access.authenticate(
      new Request("https://gateway.invalid/", {
        headers: { authorization: `Bearer ${await sign()}` },
      })
    ),
    controlInput
  );
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse(staleControl.expiresAt),
  });
  await assert.rejects(access.redeem(staleControl.grant), { status: 401 });
  assert.equal(upstream.clients.size, 0);
});

test("cross-account control permissions stay isolated across subscribers and sandboxes", async () => {
  const a = await fixture();
  const b = await fixture();
  a.deps.user = async (userId) => ({
    email: userId === "user_A" ? a.owner.email : "b@example.invalid",
    kind: "verified",
  });
  a.deps.accounts = async (email) =>
    email === a.owner.email ? [a.account] : [b.account];
  a.deps.permitted = () => true;
  a.deps.canControl = (id) => id === b.account.id;
  a.deps.agents = async (session, filter) =>
    [a.agent, b.agent].filter(
      (agent) =>
        agent.tenant === session.tenant && (!filter || agent.id === filter)
    );
  a.deps.sandbox = async (id) =>
    id === a.observed.id ? a.observed : b.observed;

  const ownerA = await a.auth(await sign("session_A", future(), "user_A"));
  const ownerB = await a.auth(await sign("session_B", future(), "user_B"));

  const listA = await a.access.list(ownerA);
  const listB = await a.access.list(ownerB);
  assert.equal(listA.machines[0]?.canControl, false);
  assert.equal(listB.machines[0]?.canControl, true);

  await assert.rejects(
    a.access.issue(ownerA, { ...a.input, permission: "control" }),
    { status: 403 }
  );
  await assert.rejects(
    a.access.issue(ownerB, { ...a.input, permission: "control" }),
    { status: 403 }
  );
  await assert.rejects(
    a.access.issue(ownerB, {
      ...b.input,
      id: a.input.id,
      permission: "control",
    }),
    { status: 403 }
  );

  const viewLeaseA = await a.access.redeem(
    (await a.access.issue(ownerA, a.input)).grant
  );
  const controlGrantB = await a.access.issue(ownerB, {
    ...b.input,
    permission: "control",
  });
  assert.equal(controlGrantB.permission, "control");
  await assert.rejects(a.access.redeem(controlGrantB.grant, viewLeaseA.lease), {
    status: 401,
  });
});
