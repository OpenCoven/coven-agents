// Local-only owner. Never accept a database endpoint, SQL or credentials from
// the caller. Only the projection reader and synthetic bindings leave by IPC.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

import { DaytonaNotFoundError, type Sandbox, SandboxState } from "@daytona/sdk";
import type { DaytonaSandboxService } from "@/lib/runner/daytona/sandbox";

const nonce = () => randomBytes(24).toString("hex");
const name = `desktop-test-${nonce()}`;
let stage = "guard";
function docker(args: string[], input?: string) {
  return execFileSync("docker", args, {
    encoding: "utf8",
    input,
    stdio: ["pipe", "pipe", "ignore"],
    timeout: 120_000,
  }).trim();
}
function sql(input: string) {
  return docker(
    [
      "exec",
      "-i",
      name,
      "psql",
      "-XAtq",
      "-U",
      "postgres",
      "-v",
      "ON_ERROR_STOP=1",
    ],
    input
  );
}
function fail() {
  console.error("Disposable database failed during", stage);
  process.exit(1);
}

async function main() {
  assert.ok(
    process.send &&
      process.connected &&
      process.env.NODE_ENV === "test" &&
      !process.env.POSTGRES_URL &&
      !process.env.DOCKER_HOST &&
      process.env.COVEN_HERMETIC_RUNNER === "1"
  );
  assert.ok(
    docker([
      "context",
      "inspect",
      "--format",
      "{{.Endpoints.docker.Host}}",
    ]).startsWith("unix:///")
  );
  const dir = mkdtempSync("/tmp/desktop-db-");
  const key = join(dir, "pg.key");
  const ca = join(dir, "pg.pem");
  let started = false;
  process.once("exit", () => {
    try {
      if (started) {
        docker(["rm", "-fv", name]);
      }
    } catch {
      process.exitCode = 1;
      console.error("Check disposable container", name);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });
  const stop = () => process.exit(0);
  process.once("disconnect", stop);
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  stage = "TLS";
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
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=DNS:localhost,IP:127.0.0.1",
      "-keyout",
      key,
      "-out",
      ca,
    ],
    { stdio: "ignore" }
  );
  stage = "container";
  started = true;
  docker([
    "run",
    "--pull=never",
    "-d",
    "--name",
    name,
    "--publish",
    "127.0.0.1::5432",
    "--entrypoint",
    "sleep",
    "postgres:17-bookworm",
    "infinity",
  ]);
  docker(["cp", key, `${name}:/tmp/pg.key`]);
  docker(["cp", ca, `${name}:/tmp/pg.pem`]);
  const password = nonce();
  docker(
    [
      "exec",
      "-i",
      name,
      "sh",
      "-c",
      "umask 077; cat >/tmp/password; chown postgres /tmp/pg.* /tmp/password; chmod 600 /tmp/pg.key",
    ],
    password
  );
  docker([
    "exec",
    "-d",
    "-e",
    "POSTGRES_PASSWORD_FILE=/tmp/password",
    name,
    "docker-entrypoint.sh",
    "postgres",
    "-c",
    "ssl=on",
    "-c",
    "ssl_cert_file=/tmp/pg.pem",
    "-c",
    "ssl_key_file=/tmp/pg.key",
  ]);
  const port = /^127\.0\.0\.1:(\d+)$/u.exec(
    docker(["port", name, "5432/tcp"])
  )?.[1];
  assert.ok(port);
  const deadline = Date.now() + 45_000;
  while (true) {
    try {
      docker(["exec", name, "pg_isready", "-U", "postgres", "-h", "127.0.0.1"]);
      break;
    } catch {
      assert.ok(Date.now() < deadline);
      // biome-ignore lint/performance/noAwaitInLoops: Sequential server readiness.
      await wait(300);
    }
  }
  const address = `127.0.0.1:${port}/postgres?sslmode=verify-full&sslrootcert=${ca}`;
  process.env.POSTGRES_URL = `postgres://postgres:${password}@${address}`;
  stage = "migrations";
  execFileSync(
    process.execPath,
    ["--import", "tsx", "lib/db/migrate.ts", "--strict"],
    { stdio: "ignore", timeout: 60_000 }
  );
  stage = "privileges";
  const reader = nonce();
  sql(`CREATE ROLE desktop_reader LOGIN PASSWORD '${reader}';
 ALTER ROLE desktop_reader SET default_transaction_read_only = on;
 ALTER ROLE desktop_reader SET statement_timeout = '3s';
 GRANT SELECT (id, email, "emailVerified", "authVersion", "subscribedUntil") ON "User" TO desktop_reader;
 GRANT SELECT (id, tenant, name, status, "desktopState", "warmStatus", "daytonaSandboxId", "sandboxGeneration", "sandboxLifecycle", "sandboxTrust", "pinnedSandboxId", "pinnedSandboxGeneration") ON "RunnerAgent" TO desktop_reader;
 GRANT SELECT (tenant, "agentId", status, "dispatchState", "daytonaAttemptId", "daytonaSessionId", "daytonaCommandId") ON "RunnerRun" TO desktop_reader;`);
  assert.equal(
    sql(
      `SELECT has_table_privilege('desktop_reader','"User"','UPDATE') OR has_any_column_privilege('desktop_reader','"RunnerOwnerCredential"','SELECT') OR has_table_privilege('desktop_reader','"RunnerAgent"','SELECT');`
    ),
    "f"
  );
  stage = "seed";
  // Keep all writes private to the process which created the container.
  // Load the application database only after fixing our generated endpoint.
  const { databaseFor } = await import("@/lib/db/access");
  const {
    databaseSubscriptionOverrideStore,
    findOrCreateFederatedUser,
    findSubscriptionOverrideUserByEmail,
    reserveDesktop,
  } = await import("@/lib/db/queries");
  const { applySubscriptionOverride, runSubscriptionCli } = await import(
    "@/lib/billing/subscription-override"
  );
  const {
    daytonaSandboxConfiguration,
    verifyDaytonaBinding,
    warmDaytonaSandbox,
  } = await import("@/lib/runner/daytona/sandbox");
  const { createRunnerStore, drizzleRunnerStoreDatabase } = await import(
    "@/lib/runner/store"
  );
  const { tenantForUser } = await import("@/lib/session");
  const { revoked, second, subscriber, users } = await import(
    "./cloud-identity"
  );
  async function reserve(accountId: string, desktopName: string) {
    const tenant = tenantForUser(accountId);
    const principal = {
      kind: "subscriber",
      tenant,
      userId: accountId,
    } as const;
    const database = databaseFor(principal);

    const store = createRunnerStore(drizzleRunnerStoreDatabase(database));
    const policy = daytonaSandboxConfiguration({
      DAYTONA_API_KEY: "fixture",
      DAYTONA_DOMAIN_ALLOW_LIST: "example.invalid",
      DAYTONA_SNAPSHOT: "coven-agents-copilot-4",
      NODE_ENV: "test",
    });

    const agentId = randomUUID();
    const sandboxId = randomUUID();
    const assignment = {
      accountId,
      agentId,
      expectedGeneration: 1,
      expectedSandboxId: sandboxId,
    };
    const created = await store.createAgent(principal, {
      familiarId: "auto",
      id: agentId,
      instructions: "test",
      model: "auto",
      name: desktopName,
      runtime: "copilot",
    });
    assert.ok(created.kind === "created");
    let machine: Sandbox | undefined;
    const daytona: DaytonaSandboxService = {
      create: (parameters) => {
        machine = {
          ...parameters,
          ...policy.resources,
          computerUse: {
            getStatus: () => Promise.resolve({ status: "running" }),
          },
          delete: () => {
            machine = undefined;
            return Promise.resolve();
          },
          gpu: 0,
          id: sandboxId,
          networkBlockAll: false,
          state: SandboxState.STARTED,
          target: policy.target,
        } as unknown as Sandbox;
        return Promise.resolve(machine);
      },
      get: (id) =>
        machine && id === sandboxId
          ? Promise.resolve(machine)
          : Promise.reject(new DaytonaNotFoundError("fixture", 404)),
    };
    const warm = await warmDaytonaSandbox(principal, created.agent, policy, {
      daytona,
      probe: () => Promise.resolve(),
      store,
    });
    assert.equal(warm.kind, "ready");
    assert.equal(await reserveDesktop(assignment, true), false);
    const binding = { expectedGeneration: 1, expectedSandboxId: sandboxId };
    assert.equal(
      await store.bindExistingSandbox(
        principal,
        agentId,
        binding,
        async (agent) => {
          await verifyDaytonaBinding(agent, binding, policy, { daytona });
        }
      ),
      "bound"
    );

    assert.equal(await reserveDesktop(assignment, true), true);
    return { id: agentId, sandboxId, tenant };
  }

  async function subscription(grant: boolean, email = subscriber.email) {
    const result = await runSubscriptionCli(
      grant
        ? ["grant", email, "1", "--reference-stdin"]
        : ["revoke", email, "--reference-stdin"],
      {
        applyOverride: (input) =>
          applySubscriptionOverride(databaseSubscriptionOverrideStore, input),
        findUserByEmail: findSubscriptionOverrideUserByEmail,
        now: () => new Date(),
        readReference: () => Promise.resolve(randomUUID()),
      }
    );
    assert.equal(result.code, 0);
  }

  async function seed() {
    const accounts = await Promise.all(
      users.map(async (user) => {
        const account = await findOrCreateFederatedUser(user.email);
        user.account = account.id as typeof user.account;
        return account.id;
      })
    );
    await subscription(true);
    await subscription(true, second.email);
    await subscription(true, revoked.email);
    await subscription(false, revoked.email);
    return {
      accounts,
      lab: await reserve(second.account, "Lab"),
      studio: await reserve(subscriber.account, "Studio"),
    };
  }

  const bindings = await seed();
  stage = "transition";
  process.on("message", async (action) => {
    switch (action) {
      case "restore":
      case "expire":
        await subscription(action === "restore");
        break;
      case "busy":
        sql(`UPDATE "RunnerAgent" SET status='running' WHERE name='Studio';`);
        break;
      case "idle":
        sql(`UPDATE "RunnerAgent" SET status='idle' WHERE name='Studio';`);
        break;
      case "excess":
        sql(
          'GRANT SELECT ("instructions") ON "RunnerAgent" TO desktop_reader;'
        );
        break;
      case "restrict":
        sql(
          'REVOKE SELECT ("instructions") ON "RunnerAgent" FROM desktop_reader;'
        );
        break;
      case "deny":
        sql(
          'REVOKE SELECT ("desktopState") ON "RunnerAgent" FROM desktop_reader;'
        );
        break;
      case "allow":
        sql(
          'GRANT SELECT ("desktopState") ON "RunnerAgent" TO desktop_reader;'
        );
        break;
      case "outage":
        sql(
          "ALTER ROLE desktop_reader NOLOGIN; SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename='desktop_reader';"
        );
        break;
      case "recover":
        sql("ALTER ROLE desktop_reader LOGIN;");
        break;
      default:
        fail();
    }
    process.send?.("ok");
  });
  process.send({
    ...bindings,
    migrations: Number(
      sql("SELECT count(*) FROM drizzle.__drizzle_migrations;")
    ),
    url: `postgres://desktop_reader:${reader}@${address}`,
  });
}
process.on("uncaughtException", fail);
main().catch(fail);
