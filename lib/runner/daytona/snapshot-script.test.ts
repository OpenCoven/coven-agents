import assert from "node:assert/strict";
import test from "node:test";
import {
  runDaytonaSnapshot,
  safeDaytonaSnapshotErrorDetail,
} from "../../../scripts/daytona-snapshot";

test("snapshot CLI verify is read-only and checks the existing profile", async () => {
  await Promise.all(
    [4, undefined, 1, 8].map(async (memory) => {
      const messages: string[] = [];
      const calls: string[] = [];
      const code = await runDaytonaSnapshot(
        {
          DAYTONA_API_KEY: "test-api-key",
          DAYTONA_SNAPSHOT: "coven-agents-copilot-2",
          NODE_ENV: "test",
        },
        {
          error: (message) => messages.push(message),
          log: (message) => messages.push(message),
        },
        ["--verify"],
        {
          create: () => {
            calls.push("create");
            return Promise.reject(new Error("must not mutate"));
          },
          get: (name) => {
            calls.push("get");
            return Promise.resolve({
              cpu: 2,
              disk: 10,
              mem: memory,
              name,
              state: "active",
            });
          },
        }
      );
      assert.equal(code, memory === 4 ? 0 : 1);
      assert.deepEqual(calls, ["get"]);
      assert.ok(messages.every((message) => message.length < 256));
    })
  );
});

test("snapshot CLI errors never echo provider credentials or unbounded input", async () => {
  const messages: string[] = [];
  const code = await runDaytonaSnapshot(
    {
      DAYTONA_API_KEY: "test-api-key",
      DAYTONA_SNAPSHOT: "coven-agents-copilot-2",
      NODE_ENV: "test",
    },
    {
      error: (message) => messages.push(message),
      log: (message) => messages.push(message),
    },
    ["--verify"],
    {
      create: () => Promise.reject(new Error("must not mutate")),
      get: () =>
        Promise.reject(new Error(`test-api-key${"x".repeat(100_000)}`)),
    }
  );
  assert.equal(code, 1);
  assert.ok(messages.every((message) => message.length < 256));
  assert.equal(messages.join("").includes("test-api-key"), false);
});

test("snapshot CLI error details redact the API key and bound provider output", () => {
  const detail = safeDaytonaSnapshotErrorDetail(
    new Error(`prefix test-api-key ${"x".repeat(100_000)}`),
    "test-api-key",
    "fallback"
  );

  assert.equal(detail.includes("test-api-key"), false);
  assert.equal(detail.includes("[REDACTED]"), true);
  assert.ok(detail.length <= 180);
});

test("snapshot CLI identifies invalid configuration without exposing values", async () => {
  const messages: string[] = [];
  const code = await runDaytonaSnapshot(
    {
      DAYTONA_SNAPSHOT: "coven-agents-copilot-2",
      NODE_ENV: "test",
    },
    {
      error: (message) => messages.push(message),
      log: (message) => messages.push(message),
    },
    ["--verify"]
  );

  assert.equal(code, 1);
  assert.deepEqual(messages, [
    "Daytona snapshot configuration is invalid: Missing required Daytona environment variable: DAYTONA_API_KEY.",
  ]);
});

test("snapshot CLI reports the bounded resource mismatch", async () => {
  const messages: string[] = [];
  const code = await runDaytonaSnapshot(
    {
      DAYTONA_API_KEY: "test-api-key",
      DAYTONA_SNAPSHOT: "coven-agents-copilot-2",
      NODE_ENV: "test",
    },
    {
      error: (message) => messages.push(message),
      log: (message) => messages.push(message),
    },
    ["--verify"],
    {
      create: () => Promise.reject(new Error("must not mutate")),
      get: (name) =>
        Promise.resolve({
          cpu: 1,
          disk: 3,
          mem: 1,
          name,
          state: "active",
        }),
    }
  );

  assert.equal(code, 1);
  assert.deepEqual(messages, [
    "Daytona snapshot verification failed: Daytona snapshot does not match the active resource policy (cpu, disk, memory). Build a new immutable generation.",
  ]);
});

test("snapshot CLI reports invalid arguments with the supported usage", async () => {
  const messages: string[] = [];
  const code = await runDaytonaSnapshot(
    { NODE_ENV: "test" },
    {
      error: (message) => messages.push(message),
      log: (message) => messages.push(message),
    },
    ["--replace"]
  );

  assert.equal(code, 1);
  assert.deepEqual(messages, [
    "Usage: daytona-snapshot.ts [--verify|--desktop]",
  ]);
});

test("desktop snapshot provisioning is explicit and derives from the unchanged pinned image", async () => {
  const { createDaytonaCopilotImage } = await import("./image");
  const base = createDaytonaCopilotImage().dockerfile;
  const name = "coven-agents-copilot-4";
  const messages: string[] = [];
  const calls: string[] = [];
  const run = (snapshot: string, approved?: string) =>
    runDaytonaSnapshot(
      {
        DAYTONA_API_KEY: "test-api-key",
        DAYTONA_SNAPSHOT: snapshot,
        DESKTOP_SNAPSHOT: approved,
        NODE_ENV: "test",
      },
      {
        error: (message) => messages.push(message),
        log: (message) => messages.push(message),
      },
      ["--desktop"],
      {
        create: ({ image, resources }) => {
          calls.push("create");
          assert.deepEqual(resources, { cpu: 2, disk: 10, memory: 4 });
          assert.ok(image.dockerfile.startsWith(base));
          assert.equal(image.contextList.length, 0);
          assert.match(
            image.dockerfile,
            /xvfb xfce4 xfce4-terminal x11vnc novnc websockify dbus-x11/u
          );
          assert.doesNotMatch(
            image.dockerfile,
            /EXPOSE|ENTRYPOINT|PASSWORD|TOKEN|SECRET|COPY|ADD |ENV /u
          );
          return Promise.resolve({ name, state: "active" });
        },
        get: (id) => {
          calls.push("get");
          return calls.length === 1
            ? Promise.reject({ statusCode: 404 })
            : Promise.resolve({
                cpu: 2,
                disk: 10,
                mem: 4,
                name: id,
                state: "active",
              });
        },
      }
    );
  assert.equal(await run(name), 1);
  assert.equal(await run(name, "coven-agents-copilot-5"), 1);
  const old = "coven-agents-copilot-3";
  assert.equal(await run(old, old), 1);
  assert.equal(calls.length, 0);
  assert.equal(await run(name, name), 0, messages.join(" "));
  assert.deepEqual(calls, ["get", "create", "get"]);
});
