import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import test, { type TestContext } from "node:test";
import { drizzle } from "drizzle-orm/postgres-js";
import { desktopAgentProjection } from "@/lib/db/queries";
import { runnerAgent } from "@/lib/db/schema";
import {
  desktopConfiguration,
  desktopProbes,
  pilotReadiness,
} from "./deployment";

function environment(): NodeJS.ProcessEnv {
  return {
    DAYTONA_API_KEY: "fixture",
    DAYTONA_DOMAIN_ALLOW_LIST: "example.invalid",
    DAYTONA_SNAPSHOT: "coven-agents-copilot-4",
    DESKTOP_ACCOUNT_IDS: randomUUID(),
    DESKTOP_ENABLED: "1",
    DESKTOP_SNAPSHOT: "coven-agents-copilot-4",
    NODE_ENV: "production",
    POSTGRES_URL: "postgres://example@db.invalid/example?sslmode=verify-full",
    WORKOS_API_KEY: "fixture",
    WORKOS_AUTH_ENABLED: "1",
    WORKOS_CLIENT_ID: "client_test",
  };
}

test("explicit deployment requires a graphical runner profile, verified database TLS and isolated credentials", () => {
  const env = environment();
  const config = desktopConfiguration(env);
  assert.equal(config.domain, "proxy.daytona.work");
  assert.equal(config.issuerMode, "client");
  assert.ok(config.runnerPolicy.configurationId);
  for (const overrides of [
    { DESKTOP_ENABLED: "0" },
    { DESKTOP_SNAPSHOT: undefined },
    { DESKTOP_SNAPSHOT: "coven-agents-copilot-5" },
    {
      DAYTONA_SNAPSHOT: "coven-agents-copilot-3",
      DESKTOP_SNAPSHOT: "coven-agents-copilot-3",
    },
    { DESKTOP_ACCOUNT_IDS: "" },
    { DESKTOP_ACCOUNT_IDS: `${randomUUID()},` },
    { WORKOS_AUTH_ENABLED: "0" },
    { WORKOS_CLIENT_ID: "bad" },
    { DESKTOP_WORKOS_ISSUER_MODE: "none" },
    { DAYTONA_API_URL: "https://untrusted.invalid/api" },
    { DAYTONA_DOMAIN_ALLOW_LIST: "" },
    { DESKTOP_PREVIEW_DOMAIN: "foo.invalid:443" },
    { DAYTONA_OTEL_ENABLED: "true" },
    { NODE_TLS_REJECT_UNAUTHORIZED: "0" },
    { POSTGRES_URL: "postgres://example@db.invalid/example?sslmode=require" },
    {
      POSTGRES_URL:
        "postgres://example@db.invalid/example?sslmode=verify-full&ssl=false",
    },
  ]) {
    assert.throws(() => desktopConfiguration({ ...env, ...overrides }));
  }
});

test("the desktop run exclusion correlates both tenant and machine, including pending cleanup", () => {
  const { sql } = drizzle
    .mock()
    .select(desktopAgentProjection)
    .from(runnerAgent)
    .toSQL();
  assert.match(
    sql,
    /r\.tenant = "RunnerAgent"\.tenant AND r\."agentId" = "RunnerAgent"\.id/u
  );
  assert.match(sql, /r\.status IN \('queued', 'running'\)/u);
  assert.match(sql, /r\."dispatchState" <> 'terminal'/u);
  for (const field of [
    "daytonaAttemptId",
    "daytonaCommandId",
    "daytonaSessionId",
  ]) {
    assert.ok(sql.includes(`r."${field}" IS NOT NULL`));
  }
  assert.doesNotMatch(sql, /credential|output|instructions|task/iu);
});

async function probe(t: TestContext, check: () => Promise<void>) {
  const server = desktopProbes(check, 60);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const base = `http://127.0.0.1:${addr.port}`;
  return (path: string, options?: RequestInit) =>
    fetch(new URL(path, base), options);
}

test("health is local, credential-free and independent of readiness", async (t) => {
  let calls = 0;
  const get = await probe(t, () => {
    calls += 1;
    return calls === 1
      ? Promise.reject(new Error("private details"))
      : Promise.resolve();
  });
  assert.deepEqual(await (await get("/healthz")).json(), { ok: true });
  const refused = await Promise.all([
    get("/readyz?query"),
    get("/api/desktop/machines"),
    get("/readyz", { method: "POST" }),
    get("/readyz", { headers: { origin: "https://example.invalid" } }),
    get("/readyz", { headers: { "x-forwarded-for": "127.0.0.1" } }),
    get("/readyz", { headers: { authorization: "Bearer fixture" } }),
  ]);
  assert.ok(refused.every((response) => response.status === 404));
  assert.equal(calls, 0);
  const down = await get("/readyz");
  assert.equal(down.status, 503);
  assert.equal(down.headers.get("cache-control"), "no-store");
  assert.deepEqual(await down.json(), { ok: false });
  const up = await get("/readyz");
  assert.equal(up.status, 200);
  assert.deepEqual(await up.json(), { ok: true });
});

test("stalled readiness stays bounded with one probe in flight and can recover", async (t) => {
  let calls = 0;
  const held = Promise.withResolvers<void>();
  const get = await probe(t, () => {
    calls += 1;
    return held.promise;
  });
  assert.equal((await get("/readyz")).status, 503);
  assert.equal((await get("/readyz")).status, 503);
  assert.equal(calls, 1);
  held.resolve();
  assert.equal((await get("/readyz")).status, 200);
  assert.equal(calls, 2);
});

test("pilot preflight redacts values and keeps dry-run, live probes and subscriber evidence distinct", async () => {
  const env: NodeJS.ProcessEnv = {
    ...environment(),
    OPENCOVEN_SCREEN_ACCOUNT_ORIGIN: "https://account.invalid",
    OPENCOVEN_SCREEN_GATEWAY: "https://gateway.invalid",
    OPENCOVEN_SCREEN_WORKOS_CLIENT_ID: "client_test",
  };
  const report = await pilotReadiness(env);
  assert.equal(report.configurationValid, true);
  assert.equal(report.controlEnabled, false);
  assert.equal(report.gatewayReady, null);
  assert.equal(report.processHealthy, null);
  assert.equal(report.dependencyReachable, null);
  assert.equal(report.databaseAuthorizationVerified, null);
  assert.equal(report.liveAcceptanceCompleted, null);
  assert.equal(report.mode, "offline");
  assert.doesNotMatch(JSON.stringify(report), /fixture|client_test|\.invalid/u);
  await Promise.all(
    [
      { DESKTOP_CONTROL_ACCOUNT_IDS: randomUUID() },
      { DESKTOP_CONTROL_ACCOUNT_IDS: "" },
      { OPENCOVEN_SCREEN_WORKOS_ISSUER_MODE: "legacy" },
      { OPENCOVEN_SCREEN_WORKOS_CLIENT_ID: "client_other" },
      { OPENCOVEN_SCREEN_GATEWAY: "http://gateway.invalid" },
      { OPENCOVEN_SCREEN_GATEWAY: "https://gateway.invalid/" },
      { OPENCOVEN_SCREEN_GATEWAY: "not-a-url" },
      { OPENCOVEN_SCREEN_ACCOUNT_ORIGIN: "https://gateway.invalid" },
      { OPENCOVEN_SCREEN_ACCOUNT_ORIGIN: "https://user@account.invalid" },
    ].map(async (overrides) => {
      const invalid = await pilotReadiness({ ...env, ...overrides });
      assert.equal(invalid.configurationValid, false);
      assert.doesNotMatch(
        JSON.stringify(invalid),
        /fixture|client_test|client_other|\.invalid/u
      );
    })
  );
  const missingEnv = await pilotReadiness({
    ...env,
    DAYTONA_API_KEY: undefined,
  });
  assert.equal(missingEnv.configurationPresent, false);
  assert.equal(missingEnv.configurationValid, false);
  assert.deepEqual(missingEnv.missing, ["DAYTONA_API_KEY"]);
  const enabled = await pilotReadiness({
    ...env,
    DESKTOP_CONTROL_ACCOUNT_IDS: env.DESKTOP_ACCOUNT_IDS,
  });
  assert.equal(enabled.controlEnabled, true);
});

test("a healthy process with a failed readiness check does not prove database access", async (t) => {
  const env: NodeJS.ProcessEnv = {
    ...environment(),
    OPENCOVEN_SCREEN_ACCOUNT_ORIGIN: "https://account.invalid",
    OPENCOVEN_SCREEN_GATEWAY: "https://gateway.invalid",
    OPENCOVEN_SCREEN_WORKOS_CLIENT_ID: "client_test",
  };
  const probes = t.mock.method(globalThis, "fetch", (url: string) => {
    const ok = url.endsWith("/healthz");
    return Promise.resolve(Response.json({ ok }, { status: ok ? 200 : 503 }));
  });
  const report = await pilotReadiness(env, true);
  assert.equal(probes.mock.callCount(), 2);
  assert.equal(report.mode, "private-probes");
  assert.equal(report.processHealthy, true);
  assert.equal(report.gatewayReady, false);
  assert.equal(report.dependencyReachable, null);
  assert.equal(report.databaseAuthorizationVerified, null);
});

test("an unreachable health probe fails closed without probing readiness", async (t) => {
  const env: NodeJS.ProcessEnv = {
    ...environment(),
    OPENCOVEN_SCREEN_ACCOUNT_ORIGIN: "https://account.invalid",
    OPENCOVEN_SCREEN_GATEWAY: "https://gateway.invalid",
    OPENCOVEN_SCREEN_WORKOS_CLIENT_ID: "client_test",
  };
  const probes = t.mock.method(globalThis, "fetch", () =>
    Promise.reject(new Error("connect ECONNREFUSED"))
  );
  const report = await pilotReadiness(env, true);
  assert.equal(probes.mock.callCount(), 1);
  assert.equal(report.processHealthy, false);
  assert.equal(report.gatewayReady, false);
  assert.equal(report.dependencyReachable, null);
  assert.equal(report.databaseAuthorizationVerified, null);
});

test("healthy and ready probes verify database authorization while leaving live acceptance null", async (t) => {
  const env: NodeJS.ProcessEnv = {
    ...environment(),
    OPENCOVEN_SCREEN_ACCOUNT_ORIGIN: "https://account.invalid",
    OPENCOVEN_SCREEN_GATEWAY: "https://gateway.invalid",
    OPENCOVEN_SCREEN_WORKOS_CLIENT_ID: "client_test",
  };
  const probes = t.mock.method(globalThis, "fetch", () =>
    Promise.resolve(Response.json({ ok: true }, { status: 200 }))
  );
  const report = await pilotReadiness(env, true);
  assert.equal(probes.mock.callCount(), 2);
  assert.equal(report.processHealthy, true);
  assert.equal(report.gatewayReady, true);
  assert.equal(report.dependencyReachable, true);
  assert.equal(report.databaseAuthorizationVerified, true);
  assert.equal(report.graphicalDesktopAvailable, null);
  assert.equal(report.identityVerified, null);
  assert.equal(report.liveAcceptanceCompleted, null);
  assert.equal(report.machineOwnershipVerified, null);
  assert.equal(report.subscriptionVerified, null);
});

test("desktop-gateway CLI --preflight exits cleanly on valid config and nonzero on invalid config", () => {
  const env: NodeJS.ProcessEnv = {
    ...environment(),
    OPENCOVEN_SCREEN_ACCOUNT_ORIGIN: "https://account.invalid",
    OPENCOVEN_SCREEN_GATEWAY: "https://gateway.invalid",
    OPENCOVEN_SCREEN_WORKOS_CLIENT_ID: "client_test",
    PATH: process.env.PATH,
  };
  const args = [
    "--conditions=react-server",
    "--import",
    "tsx",
    "scripts/desktop-gateway.ts",
    "--preflight",
  ];
  const valid = spawnSync(process.execPath, args, {
    encoding: "utf8",
    env,
    timeout: 15_000,
  });
  assert.equal(valid.status, 0);
  const parsed = JSON.parse(valid.stdout);
  assert.equal(parsed.configurationValid, true);
  assert.equal(parsed.controlEnabled, false);
  assert.doesNotMatch(valid.stdout, /fixture|client_test|\.invalid/u);

  const invalid = spawnSync(process.execPath, args, {
    encoding: "utf8",
    env: { ...env, DESKTOP_CONTROL_ACCOUNT_IDS: randomUUID() },
    timeout: 15_000,
  });
  assert.equal(invalid.status, 1);
  assert.equal(JSON.parse(invalid.stdout).configurationValid, false);
});
