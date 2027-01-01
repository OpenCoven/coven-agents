import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { DaytonaNotFoundError, type Sandbox, SandboxState } from "@daytona/sdk";
import { and, eq, sql } from "drizzle-orm";
import { DesktopAccess, Refusal } from "@/lib/desktop/access";
import {
  type DaytonaSandboxService,
  daytonaSandboxConfiguration,
  deleteDaytonaSandbox,
  verifyDaytonaBinding,
  warmDaytonaSandbox,
} from "@/lib/runner/daytona/sandbox";
import { hashRunRequest } from "@/lib/runner/evidence";
import {
  createRunnerStore,
  drizzleRunnerStoreDatabase,
} from "@/lib/runner/store";
import { tenantForUser } from "@/lib/session";
import { databaseFor } from "./access";
import { desktopAgentProjection, reserveDesktop } from "./queries";
import { runnerAgent } from "./schema";

const url = process.env.DESKTOP_RESERVATION_TEST_URL;

test("PostgreSQL reserves only first-generation never-run warm pins, blocks dispatch and permits decommission", {
  skip: !url,
}, async (t) => {
  assert.ok(url && process.env.POSTGRES_URL === url);
  const accountId = randomUUID();
  const tenant = tenantForUser(accountId);
  const principal = { kind: "subscriber", tenant, userId: accountId } as const;
  const database = databaseFor(principal);
  t.after(() => database.$client.end());
  const store = createRunnerStore(drizzleRunnerStoreDatabase(database));
  const policy = daytonaSandboxConfiguration({
    DAYTONA_API_KEY: "fixture",
    DAYTONA_DOMAIN_ALLOW_LIST: "example.invalid",
    DAYTONA_SNAPSHOT: "coven-agents-copilot-4",
    NODE_ENV: "test",
  });
  const prepare = async () => {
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
      name: "Studio",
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
    const start = () =>
      store.startRun(principal, {
        agentId,
        authVersion: 1,
        id: randomUUID(),
        operationId: randomUUID(),
        requestHash: hashRunRequest(agentId, "test", "unrestricted", null),
        task: "test",
      });
    return { agentId, assignment, daytona, start };
  };

  const { assignment, start, daytona, agentId } = await prepare();
  const access = new DesktopAccess({
    accounts: () => Promise.resolve([]),
    agents: (session) =>
      database
        .select(desktopAgentProjection)
        .from(runnerAgent)
        .where(
          and(
            eq(runnerAgent.tenant, session.tenant),
            eq(runnerAgent.id, agentId)
          )
        ),
    permitted: () => true,
    runnerPolicy: policy,
    sandbox: daytona.get,
    sessionExpiry: () => Promise.resolve(Date.now() + 60_000),
    user: () => Promise.resolve({ kind: "rejected" }),
    verify: () => Promise.resolve({ kind: "rejected" }),
  });
  // Test only machine admission on a disposable database. No User,
  // entitlement, token or provider credential is created by this test.
  const owner = {
    accountId,
    authVersion: 1,
    deadline: Date.now() + 60_000,
    email: "test@example.invalid",
    sessionId: "fixture",
    subscribed: true,
    tokenExpiry: Date.now() + 60_000,
    userId: "fixture",
  };
  const issue = () =>
    access.issue(owner, {
      accountId,
      generation: 1,
      id: agentId,
      permission: "view",
    });
  await assert.rejects(issue(), Refusal);
  assert.equal(await reserveDesktop(assignment, false), true);
  await Promise.all(
    [
      { accountId: randomUUID() },
      { agentId: randomUUID() },
      { expectedGeneration: 2 },
      { expectedSandboxId: randomUUID() },
    ].map(async (change) => {
      assert.equal(
        await reserveDesktop({ ...assignment, ...change }, true),
        false
      );
    })
  );
  const results = await Promise.all([
    reserveDesktop(assignment, true),
    reserveDesktop(assignment, true),
  ]);
  assert.deepEqual(results.sort(), [false, true]);
  assert.equal((await access.list(owner)).machines[0]?.status, "ready");
  assert.ok((await issue()).grant);
  assert.deepEqual(await start(), {
    kind: "sandbox_binding_refused",
    reason: "fence_outstanding",
  });
  const refused = (error: unknown) =>
    error instanceof Error &&
    error.cause instanceof Error &&
    error.cause.message === "Desktop agent is reserved";
  await assert.rejects(
    database.execute(
      sql`INSERT INTO "RunnerRun" ("agentId", tenant, "agentInstructions", "agentModel", "agentRuntime", "operationId", "requestHash", task) VALUES (${agentId}, ${tenant}, 'fixture', 'auto', 'copilot', ${randomUUID()}, ${"a".repeat(64)}, 'fixture')`
    ),
    refused
  );
  await assert.rejects(
    database.execute(
      sql`INSERT INTO "RunnerOwnerCredential" ("agentId",tenant) VALUES (${agentId},${tenant})`
    ),
    refused
  );
  await assert.rejects(
    database.execute(
      sql`UPDATE "RunnerAgent" SET "desktopState"='fresh' WHERE id=${agentId}`
    )
  );
  await assert.rejects(
    database.execute(
      sql`UPDATE "RunnerAgent" SET "daytonaSandboxId"=${randomUUID()} WHERE id=${agentId}`
    )
  );
  assert.equal(
    (await deleteDaytonaSandbox(principal, agentId, { daytona, store })).kind,
    "deleted"
  );
  assert.equal(await store.getAgent(principal, agentId), null);
  const used = await prepare();
  assert.equal((await used.start()).kind, "created");
  await database.execute(
    sql`DELETE FROM "RunnerRun" WHERE "agentId"=${used.agentId}`
  );
  assert.equal(await reserveDesktop(used.assignment, true), false);
  assert.equal(
    (
      await deleteDaytonaSandbox(principal, used.agentId, {
        daytona: used.daytona,
        store,
      })
    ).kind,
    "deleted"
  );
});
