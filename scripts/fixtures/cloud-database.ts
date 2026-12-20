import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { users } from "./cloud-identity";

type Machine = { tenant: string; id: string; sandboxId: string };

export async function disposableDatabase() {
  assert.ok(
    !process.env.POSTGRES_URL &&
      !process.env.DOCKER_HOST &&
      process.env.NODE_ENV === "test"
  );
  const child = fork("scripts/fixtures/cloud-postgres.ts", [], {
    env: {
      COVEN_HERMETIC_RUNNER: "1",
      DOCKER_CONFIG: process.env.DOCKER_CONFIG,
      DOCKER_CONTEXT: process.env.DOCKER_CONTEXT,
      HOME: process.env.HOME,
      NODE_ENV: "test",
      PATH: process.env.PATH,
    },
    execArgv: ["--conditions=react-server", "--import", "tsx"],
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  let stopping = false;
  const exit = once(child, "exit");
  child.once("exit", () => {
    if (!stopping) {
      process.exit(1);
    }
  });
  async function close() {
    stopping = true;
    if (child.connected) {
      child.disconnect();
    }
    const [code] = await exit;
    assert.equal(code, 0);
  }
  try {
    const [data] = (await once(child, "message")) as [
      {
        accounts: string[];
        lab: Machine;
        studio: Machine;
        url: string;
        migrations: number;
      },
    ];
    process.env.POSTGRES_URL = data.url;
    for (const [index, user] of users.entries()) {
      user.account = data.accounts[index] as typeof user.account;
    }
    const { desktopReaders } = await import("@/lib/desktop/database");
    const { checkDesktopDatabase } = await import("@/lib/db/queries");
    await checkDesktopDatabase();
    return {
      async apply(action: string) {
        child.send(action);
        const [result] = await once(child, "message");
        assert.equal(result, "ok");
      },
      close,
      desktopReaders,
      lab: data.lab,
      migrations: data.migrations,
      studio: data.studio,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
