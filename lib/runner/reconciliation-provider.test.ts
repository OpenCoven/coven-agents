import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DaytonaNotFoundError } from "@daytona/sdk";
import type {
  RunnerAttemptLogSnapshot,
  RunnerAttemptSnapshotInput,
  RunnerReconciliationContext,
  RunnerReconciliationProvider,
  RunnerStopAttemptResult,
} from "./attempt-reconcile";
import { daytonaReconciliationProvider } from "./daytona/reconcile";
import { DaytonaSandboxLifecycleError } from "./daytona/sandbox";
import type {
  RunnerDispatchAuthority,
  RunnerExecutionAttemptId,
  RunnerRunRecord,
} from "./types";

const attemptId =
  "53af1a29-4e98-43d6-ac5b-3b9dcba5e730" as RunnerExecutionAttemptId;
const authority = {
  attemptId,
  expectedVersion: 2,
  leaseToken: "lease",
  runId: "00000000-0000-4000-8000-000000000002",
} as RunnerDispatchAuthority;
const run = {
  agentId: "00000000-0000-4000-8000-000000000001",
  tenant: "tenant_a",
} as RunnerRunRecord;

const daytonaLog = `${JSON.stringify({
  data: { content: "terminal output", model: "auto" },
  timestamp: "2026-08-28T15:00:00.000Z",
  type: "assistant.message",
})}\n`;
const snapshot: RunnerAttemptLogSnapshot = {
  cursor: daytonaLog.length,
  events: [],
  exitCode: 0,
  logsSettled: true,
  status: "completed",
  summary: {
    fileOperations: [],
    output: "terminal output",
    premiumRequests: null,
    sessionId: null,
    status: "completed",
    toolCalls: [],
  },
};

type ProviderExercise = Readonly<{
  provider: RunnerReconciliationProvider;
  setResolve: (result: "absent" | "error" | "present") => void;
  setStop: (result: RunnerStopAttemptResult) => void;
  snapshotInput: () => RunnerAttemptSnapshotInput | undefined;
}>;

class DeterministicFakeRecoveryProvider
  implements RunnerReconciliationProvider
{
  readonly context = {} as RunnerReconciliationContext;
  private resolve: "absent" | "error" | "present" = "present";
  private stopResult: RunnerStopAttemptResult = { kind: "stopped" };
  lastSnapshot: RunnerAttemptSnapshotInput | undefined;

  resolveExecutionContext() {
    if (this.resolve === "error") {
      return Promise.reject(new Error("ambiguous provider failure"));
    }
    return Promise.resolve(this.resolve === "absent" ? null : this.context);
  }

  snapshot(input: RunnerAttemptSnapshotInput) {
    this.lastSnapshot = input;
    return Promise.resolve(snapshot);
  }

  stop() {
    return Promise.resolve(this.stopResult);
  }

  setResolve(result: "absent" | "error" | "present"): void {
    this.resolve = result;
  }

  setStop(result: RunnerStopAttemptResult): void {
    this.stopResult = result;
  }
}

function deterministicFakeRecoveryProvider(): ProviderExercise {
  const provider = new DeterministicFakeRecoveryProvider();
  return {
    provider,
    setResolve: (result) => {
      provider.setResolve(result);
    },
    setStop: (result) => {
      provider.setStop(result);
    },
    snapshotInput: () => provider.lastSnapshot,
  };
}

function daytonaRecoveryProvider(): ProviderExercise {
  let resolve: "absent" | "error" | "present" = "present";
  let stopResult: RunnerStopAttemptResult = { kind: "stopped" };
  let lastSnapshot: RunnerAttemptSnapshotInput | undefined;
  const sandbox = {
    process: {
      createSession: () => Promise.resolve(),
      deleteSession: () => {
        switch (stopResult.kind) {
          case "provider_not_found":
            return Promise.reject(new DaytonaNotFoundError("absent"));
          case "provider_unavailable":
            return Promise.reject(
              new DaytonaSandboxLifecycleError("unavailable", {
                retryable: true,
              })
            );
          case "sandbox_reset_required":
            return Promise.reject(new Error("ambiguous"));
          default:
            return Promise.resolve();
        }
      },
      executeCommand: () => Promise.resolve({ exitCode: 0 }),
      executeSessionCommand: () => Promise.resolve({ exitCode: 0 }),
      getSessionCommand: (_sessionId: string, commandId: string) => {
        lastSnapshot = {
          attemptId,
          commandId,
          context: {} as RunnerReconciliationContext,
          credential: null,
          cursor: 0,
          harness: "copilot",
          runId: authority.runId,
        };
        return Promise.resolve({ exitCode: 0 });
      },
      getSessionCommandLogs: () =>
        Promise.resolve({
          output: "",
          stderr: "",
          stdout: daytonaLog,
        }),
      listSessions: () => Promise.resolve([]),
    },
  };
  const provider = daytonaReconciliationProvider({
    daytona: {
      create: () => Promise.reject(new Error("not invoked")),
      get: () => {
        if (resolve === "absent") {
          return Promise.reject(new DaytonaNotFoundError("absent"));
        }
        if (resolve === "error") {
          return Promise.reject(new Error("ambiguous provider failure"));
        }
        return Promise.resolve(sandbox as never);
      },
    },
  });
  return {
    provider,
    setResolve: (result) => {
      resolve = result;
    },
    setStop: (result) => {
      stopResult = result;
    },
    snapshotInput: () => lastSnapshot,
  };
}

function reconciliationProviderContract(
  name: string,
  createExercise: () => ProviderExercise
): void {
  test(`${name} confirms only explicit context absence`, async () => {
    const exercise = createExercise();

    exercise.setResolve("present");
    assert.ok(
      await exercise.provider.resolveExecutionContext(run, authority),
      "present provider context must remain available"
    );
    exercise.setResolve("absent");
    assert.equal(
      await exercise.provider.resolveExecutionContext(run, authority),
      null
    );
    exercise.setResolve("error");
    await assert.rejects(
      exercise.provider.resolveExecutionContext(run, authority)
    );
  });

  test(`${name} forwards snapshots without changing cursor, output, or terminal status`, async () => {
    const exercise = createExercise();
    const context = await exercise.provider.resolveExecutionContext(
      run,
      authority
    );
    assert.ok(context);
    const input = {
      attemptId,
      commandId: "command",
      context,
      credential: null,
      cursor: 0,
      harness: "copilot" as const,
      runId: authority.runId,
    };

    const forwarded = await exercise.provider.snapshot?.(input);

    assert.equal(forwarded?.cursor, snapshot.cursor);
    assert.equal(forwarded?.summary.output, "terminal output");
    assert.equal(forwarded?.status, "completed");
    assert.equal(exercise.snapshotInput()?.commandId, "command");
  });

  test(`${name} preserves stop outcomes`, async () => {
    const outcomes = await Promise.all(
      (
        [
          "stopped",
          "provider_not_found",
          "provider_unavailable",
          "sandbox_reset_required",
        ] as const
      ).map(async (kind) => {
        const isolated = createExercise();
        const context = await isolated.provider.resolveExecutionContext(
          run,
          authority
        );
        assert.ok(context);
        isolated.setStop({ kind });
        return await isolated.provider.stop(context, {
          attemptId,
          runId: authority.runId,
        });
      })
    );
    assert.deepEqual(
      outcomes,
      name === "Daytona recovery provider"
        ? [
            { kind: "cleanup_required" },
            { kind: "cleanup_required" },
            { kind: "provider_unavailable" },
            { kind: "cleanup_required" },
          ]
        : [
            { kind: "stopped" },
            { kind: "provider_not_found" },
            { kind: "provider_unavailable" },
            { kind: "sandbox_reset_required" },
          ]
    );
  });
}

reconciliationProviderContract(
  "deterministic fake recovery provider",
  deterministicFakeRecoveryProvider
);
reconciliationProviderContract(
  "Daytona recovery provider",
  daytonaRecoveryProvider
);

test("Daytona reconciliation resolves the admitted sandbox by its exact provider ID", async () => {
  const sandboxId = "fixture-bound-sandbox-id";
  const boundRun = {
    ...run,
    sandboxBinding: { expectedGeneration: 7, expectedSandboxId: sandboxId },
  };
  const sandbox = { id: sandboxId };
  let observed: { id: string } | null = sandbox;
  const lookups: string[] = [];
  const provider = daytonaReconciliationProvider({
    daytona: {
      create: () => Promise.reject(new Error("must not create")),
      get: (id) => {
        lookups.push(id);
        return id === sandboxId && observed
          ? Promise.resolve(observed as never)
          : Promise.reject(new DaytonaNotFoundError("absent"));
      },
    },
  });

  assert.equal(
    await provider.resolveExecutionContext(boundRun, authority),
    sandbox
  );
  observed = { id: "different-sandbox" };
  await assert.rejects(provider.resolveExecutionContext(boundRun, authority));
  observed = null;
  assert.equal(
    await provider.resolveExecutionContext(boundRun, authority),
    null
  );
  assert.deepEqual(lookups, [sandboxId, sandboxId, sandboxId]);
});

test("Daytona reconciliation has no cross-tenant provider inventory input", () => {
  const source = readFileSync(
    new URL("./daytona/reconcile.ts", import.meta.url),
    "utf8"
  );

  assert.match(source, /daytonaSandboxName\(run\.tenant, run\.agentId\)/u);
  assert.doesNotMatch(source, /\.list\(/u);
});
