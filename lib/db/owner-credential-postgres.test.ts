import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import postgres from "postgres";
import {
  ownerBearerDigest,
  ownerCredentialLifetimeMs,
} from "../runner/owner-credential";
import { tenantForUser } from "../session";

const url = process.env.OWNER_CREDENTIAL_TEST_URL;

test("scoped issuance persists only the digest and revocation takes effect on the next lookup", {
  skip: !url,
}, async (t) => {
  assert.ok(url && process.env.POSTGRES_URL === url);
  const {
    issueOwnerCredential,
    listOwnerCredentials,
    mayDispatchOwnerRun,
    revokeOwnerCredential,
    findAuthorizedOwnerCredential,
  } = await import("./owner-credentials");
  const sql = postgres(url, { max: 1 });
  const userId = randomUUID();
  const agentId = randomUUID();
  const tenant = tenantForUser(userId);
  const owner = { authVersion: 0, tenant, userId };
  try {
    await sql`insert into "User" (id,email) values (${userId}, 'fixture@example.invalid')`;
    await sql`insert into "RunnerAgent" (id,tenant,name,instructions,model,runtime) values (${agentId},${tenant},'fixture','fixture','auto','copilot')`;
    const issued = await issueOwnerCredential(owner, agentId, ["run:read"]);
    assert.ok(issued);
    const digest = ownerBearerDigest(`Bearer ${issued.secret}`);
    assert.ok(digest);
    const [row] =
      await sql`select * from "RunnerOwnerCredential" where id = ${issued.id}`;
    assert.equal(row.digest, digest);
    assert.equal(JSON.stringify(row).includes(issued.secret), false);
    const [listed] = await listOwnerCredentials(owner, agentId);
    assert.equal("digest" in listed || "secret" in listed, false);
    const runId = randomUUID();
    await sql`INSERT INTO "RunnerRun" (id, "agentId", tenant, "agentInstructions", "agentModel", "agentRuntime", "operationId", "requestHash", task,status,"dispatchState","completedAt") VALUES (${runId},${agentId}, ${tenant}, 'fixture', 'auto', 'copilot', ${randomUUID()}, ${"a".repeat(64)}, 'fixture','cancelled','terminal',now())`;
    assert.equal(
      (await findAuthorizedOwnerCredential(digest, "run:read", { runId }))?.id,
      issued.id
    );
    // Issuance and immediate dispatch must agree even on separate hosts.
    // Keep validation on the database clock without an acceptance window.
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 60_000 });
    const machine = await issueOwnerCredential(owner, agentId, [
      "run:start",
      "run:events",
    ]);
    t.mock.timers.reset();
    assert.ok(machine);
    assert.equal(
      machine.expiresAt.getTime() - machine.issuedAt.getTime(),
      ownerCredentialLifetimeMs
    );
    const mayDispatch = () =>
      mayDispatchOwnerRun(machine.id, agentId, tenant, owner.authVersion);
    assert.equal(await mayDispatch(), true);
    await sql`update "RunnerOwnerCredential" set "issuedAt"=now()+interval '1 minute', "expiresAt"=now()+interval '2 minutes' where id=${machine.id}`;
    assert.equal(await mayDispatch(), false);
    await sql`update "RunnerOwnerCredential" set "issuedAt"=now(), "expiresAt"=now()+interval '1 hour', scopes=array['run:events'] where id=${machine.id}`;
    assert.equal(await mayDispatch(), false);
    await sql`update "RunnerOwnerCredential" set scopes=array['run:start'], "issuedAt"=now()-interval '2 hours', "expiresAt"=now()-interval '1 hour' where id=${machine.id}`;
    assert.equal(await mayDispatch(), false);
    const machineDigest = ownerBearerDigest(`Bearer ${machine.secret}`);
    assert.ok(machineDigest);
    assert.equal(
      await findAuthorizedOwnerCredential(machineDigest, "run:start", {
        agentId,
      }),
      null
    );
    await sql`update "RunnerOwnerCredential" set "issuedAt"=now(), "expiresAt"=now()+interval '1 hour' where id=${machine.id}`;
    assert.equal(await mayDispatch(), true);
    const lookup = () =>
      findAuthorizedOwnerCredential(digest, "run:read", { agentId });
    assert.equal((await lookup())?.id, issued.id);
    assert.equal(
      await findAuthorizedOwnerCredential(digest, "run:start", { agentId }),
      null
    );
    assert.equal(
      await findAuthorizedOwnerCredential(digest, "run:read", {
        agentId: randomUUID(),
      }),
      null
    );
    await sql`update "User" set "authVersion"=1 where id=${userId}`;
    assert.equal(await lookup(), null);
    assert.equal(await mayDispatch(), false);
    await sql`update "User" set "authVersion"=0 where id=${userId}`;
    assert.equal(
      await revokeOwnerCredential(
        { ...owner, userId: randomUUID() },
        agentId,
        machine.id
      ),
      false
    );
    assert.equal(await revokeOwnerCredential(owner, agentId, machine.id), true);
    assert.equal(await mayDispatch(), false);
    assert.equal(await revokeOwnerCredential(owner, agentId, issued.id), true);
    assert.equal(await lookup(), null);
  } finally {
    await sql.end();
    const { db } = await import("./queries");
    await db.$client.end();
  }
});
