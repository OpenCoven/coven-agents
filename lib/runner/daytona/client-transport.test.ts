import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { Daytona } from "@daytona/sdk";
import { DaytonaRunnerClient, daytonaClientForDeadline } from "./client";
import { classifyDaytonaProviderError } from "./sandbox";

test("the runner SDK reads from the configured endpoint and enforces the attempt deadline on the wire", async (t) => {
  const requests: string[] = [];
  const server = createServer((request, response) => {
    const path = request.url ?? "";
    requests.push(`${request.method} ${path}`);
    const reply = () => {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ name: "fixture", state: "active" }));
    };
    if (path.endsWith("/slow")) {
      const timer = setTimeout(reply, 2500);
      response.once("close", () => clearTimeout(timer));
    } else {
      reply();
    }
  });
  server.on("upgrade", (_request, socket) => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => {
    server.closeAllConnections();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const endpoint = `https://127.0.0.1:${address.port}/api`;
  const sdk = daytonaClientForDeadline(2000, {
    environment: {
      DAYTONA_API_KEY: "fixture-local-only",
      DAYTONA_API_URL: endpoint,
      DAYTONA_REQUEST_TIMEOUT_MS: "30000",
      DAYTONA_SNAPSHOT: "coven-agents-copilot-3",
      NODE_ENV: "test",
    },
    factory(configuration) {
      assert.equal(configuration.apiUrl, endpoint);
      // The application validates HTTPS. Use plain HTTP only for this loopback fixture.
      return new Daytona({
        ...configuration,
        apiUrl: endpoint.replace("https:", "http:"),
      });
    },
    now: () => 1000,
  });
  try {
    assert.equal((await sdk.snapshot.get("fixture")).name, "fixture");
    await assert.rejects(sdk.snapshot.get("slow"), {
      name: "DaytonaConnectionTimeoutError",
    });
    assert.deepEqual(
      requests.filter((path) => path.includes("/snapshots/")),
      ["GET /api/snapshots/fixture", "GET /api/snapshots/slow"]
    );
  } finally {
    await sdk[Symbol.asyncDispose]();
  }
});

test("a toolbox 404 does not prove a Daytona sandbox is gone", async (t) => {
  const sandboxPath = "/api/sandbox/existing";
  const missingPath = "/api/sandbox/missing";
  const requests: string[] = [];
  const server = createServer((request, response) => {
    const path = request.url ?? "";
    requests.push(path);
    if (path === sandboxPath) {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ id: "existing", name: "fixture" }));
      return;
    }
    response.writeHead(404, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ message: "not found" }));
  });
  t.after(() => {
    server.closeAllConnections();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const sdk = new DaytonaRunnerClient({
    apiKey: "fixture-local-only",
    apiUrl: `http://127.0.0.1:${address.port}/api`,
    requestTimeoutMs: 5000,
    resources: { cpu: 2, disk: 10, memory: 4 },
    snapshotName: "coven-agents-copilot-3",
    target: "us",
  });
  try {
    await assert.rejects(
      sdk.get("existing"),
      (error) => classifyDaytonaProviderError(error) === "retryable"
    );
    await assert.rejects(
      sdk.get("missing"),
      (error) => classifyDaytonaProviderError(error) === "not_found"
    );
    assert.deepEqual(requests, [
      sandboxPath,
      `${sandboxPath}/toolbox-proxy-url`,
      sandboxPath,
      missingPath,
      missingPath,
    ]);
  } finally {
    await sdk[Symbol.asyncDispose]();
  }
});
