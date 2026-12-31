// Explicit disposable service test. No dotenv, external provider or hosted DB.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { disposableDatabase } from "@/scripts/fixtures/cloud-database";

async function available(port: number) {
  const server = createServer().listen(port, "127.0.0.1");
  await once(server, "listening");
  server.close();
  await once(server, "close");
}
async function get(
  path: string,
  status: number,
  headers?: Record<string, string>
) {
  const res = await fetch(`http://127.0.0.1:${path}`, {
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(3500),
  });
  assert.equal(res.status, status);
  return res;
}

test("isolated desktop service validates reader, probes, loss of access, shutdown and restart", {
  skip: process.env.COVEN_DESKTOP_TEST_DB !== "1",
  timeout: 180_000,
}, async (t) => {
  await Promise.all([available(3047), available(3048)]);
  const db = await disposableDatabase();
  t.after(() => db.close());
  const env: NodeJS.ProcessEnv = {
    DAYTONA_API_KEY: "fixture",
    DAYTONA_DOMAIN_ALLOW_LIST: "example.invalid",
    DAYTONA_SNAPSHOT: "coven-agents-copilot-4",
    DESKTOP_ACCOUNT_IDS: randomUUID(),
    DESKTOP_ENABLED: "1",
    DESKTOP_SNAPSHOT: "coven-agents-copilot-4",
    NODE_ENV: "production",
    PATH: process.env.PATH,
    POSTGRES_URL: process.env.POSTGRES_URL,
    WORKOS_API_KEY: "fixture",
    WORKOS_AUTH_ENABLED: "1",
    WORKOS_CLIENT_ID: "client_test",
  };
  const args = [
    "--conditions=react-server",
    "--import",
    "tsx",
    "scripts/desktop-gateway.ts",
  ];
  const validate = (overrides: Record<string, string>) =>
    spawnSync(process.execPath, [...args, "--check"], {
      env: { ...env, ...overrides },
      timeout: 15_000,
    }).status;
  assert.equal(validate({}), 0);
  assert.equal(validate({ DESKTOP_ENABLED: "0" }), 1);
  const launch = async (signal: NodeJS.Signals, exercise: boolean) => {
    const child = spawn(process.execPath, args, { env });
    const exit = once(child, "exit");
    try {
      const deadline = Date.now() + 15_000;
      while (
        // biome-ignore lint/performance/noAwaitInLoops: Sequential startup polling.
        !(await fetch("http://127.0.0.1:3048/healthz", {
          redirect: "error",
          signal: AbortSignal.timeout(1000),
        })
          .then((r) => r.ok)
          .catch(() => false))
      ) {
        assert.ok(Date.now() < deadline && child.exitCode === null);
        await wait(100);
      }
      await get("3048/readyz", 200);
      if (exercise) {
        await get("3047/healthz", 404);
        await get("3047/metrics", 404);
        await get("3047/readyz", 404);
        await get("3047/api/desktop/machines", 401);
        await get("3048/metrics", 404, { origin: "https://example.invalid" });
        await get("3048/metrics", 404, { "x-forwarded-for": "fixture" });
        const metrics = await get("3048/metrics", 200);
        assert.equal(metrics.headers.get("cache-control"), "no-store");
        assert.deepEqual(await metrics.json(), {
          active: 0,
          controllers: 0,
          draining: false,
          opened: 0,
          pending: 0,
          refusals: 4,
          requests: 4,
          upstreams: 0,
        });
        await db.apply("excess");
        await get("3048/readyz", 503);
        await db.apply("restrict");
        await get("3048/readyz", 200);
        await db.apply("deny");
        await get("3048/readyz", 503);
        await get("3048/healthz", 200);
        await db.apply("allow");
        await get("3048/readyz", 200);
      }
    } finally {
      child.kill(signal);
      const timer = setTimeout(() => child.kill("SIGKILL"), 8000);
      const [code] = await exit;
      clearTimeout(timer);
      assert.equal(code, 0);
      assert.equal(
        child.stdout.readableLength + child.stderr.readableLength,
        0
      );
    }
    await Promise.all([available(3047), available(3048)]);
  };
  await launch("SIGTERM", true);
  await db.apply("excess");
  const refused = spawnSync(process.execPath, args, { env, timeout: 12_000 });
  assert.equal(refused.status, 1);
  assert.equal(
    refused.stderr.toString().trim(),
    "Desktop gateway disabled or configuration unavailable."
  );
  await db.apply("restrict");
  await launch("SIGINT", false);
});
