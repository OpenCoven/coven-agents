// Local integration only. No environment, provider SDK, persisted account
// or production verifier keys are used here. Both listeners are ephemeral.

import { once } from "node:events";
import {
  existsSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import WebSocket, { WebSocketServer } from "ws";
import {
  createWorkOSAccessTokenVerifier,
  WORKOS_ISSUER,
} from "@/lib/auth/workos-access-token";
import { DesktopAccess } from "@/lib/desktop/access";
import { desktopGateway } from "@/lib/desktop/gateway";
import {
  daytonaSandboxLabels,
  daytonaSandboxName,
} from "@/lib/runner/daytona/names";
import {
  DAYTONA_CREDENTIAL_BOUNDARY_VERSION,
  daytonaSandboxConfiguration,
} from "@/lib/runner/daytona/sandbox";
import { tenantForUser } from "@/lib/session";

async function run() {
  if (
    process.argv[2] !== "--loopback-fixture" ||
    process.env.NODE_ENV === "production"
  ) {
    throw new Error("Developer fixture only");
  }
  const directory = mkdtempSync(join(tmpdir(), "coven-desktop-"));
  const out = join(directory, "connection.json");
  const revoke = join(directory, "revoke");
  process.once("exit", () =>
    rmSync(directory, { force: true, recursive: true })
  );
  const accountId = "00000000-0000-4000-8000-000000000001";
  const id = "00000000-0000-4000-8000-000000000002";
  const sandboxId = "00000000-0000-4000-8000-000000000003";
  const tenant = tenantForUser(accountId);
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const clientId = "client_local";
  const until = Date.now() + 1_800_000;
  const token = await new SignJWT({ client_id: clientId, sid: "session_A" })
    .setIssuer(`${WORKOS_ISSUER}/user_management/${clientId}`)
    .setSubject("user_A")
    .setIssuedAt()
    .setExpirationTime(Math.floor(until / 1000))
    .setProtectedHeader({ alg: "RS256" })
    .sign(privateKey);
  const runnerPolicy = daytonaSandboxConfiguration({
    DAYTONA_API_KEY: "fixture",
    DAYTONA_DOMAIN_ALLOW_LIST: "example.invalid",
    DAYTONA_SNAPSHOT: "coven-agents-copilot-4",
    NODE_ENV: "test",
  });
  const access = new DesktopAccess({
    accounts: async () => [
      {
        authVersion: 1,
        emailVerified: true,
        id: accountId,
        subscribedUntil: new Date(until),
      },
    ],
    agents: async (session, filter) =>
      session.tenant === tenant && (!filter || filter === id)
        ? [
            {
              busy: false,
              daytonaSandboxId: sandboxId,
              desktopState: "reserved",
              id,
              name: "Studio",
              pinnedSandboxGeneration: 1,
              pinnedSandboxId: sandboxId,
              sandboxGeneration: 1,
              sandboxLifecycle: "ready",
              sandboxTrust: "unrestricted",
              tenant,
              warmStatus: "ready",
            },
          ]
        : [],
    permitted: (value) => value === accountId,
    runnerPolicy,
    sandbox: async () => ({
      ...runnerPolicy.resources,
      autoArchiveInterval: runnerPolicy.autoArchiveInterval,
      autoDeleteInterval: runnerPolicy.autoDeleteInterval,
      autoPauseInterval: 0,
      autoStopInterval: runnerPolicy.autoStopInterval,
      computerUse: { getStatus: async () => ({ status: "running" }) },
      domainAllowList: runnerPolicy.domainAllowList,
      getSignedPreviewUrl: async () => ({
        port: 6080,
        sandboxId,
        url: "https://6080-opaque.preview.invalid/",
      }),
      gpu: 0,
      id: sandboxId,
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
      target: runnerPolicy.target,
    }),
    sessionExpiry: async () => (existsSync(revoke) ? 0 : until),
    user: async () => ({ email: "alice@example.invalid", kind: "verified" }),
    verify: createWorkOSAccessTokenVerifier(
      { apiKey: "fixture", clientId },
      {
        issuerMode: "client",
        keys: createLocalJWKSet({ keys: [await exportJWK(publicKey)] }),
      }
    ),
  });
  const upstream = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  upstream.on("connection", (peer) => {
    peer.send(Buffer.from("RFB 003.008\n"));
    peer.on("message", (data) => peer.send(data));
  });
  await once(upstream, "listening");
  const addr = upstream.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Missing loopback address");
  }
  const server = desktopGateway(
    access,
    "preview.invalid",
    () => new WebSocket(`ws://127.0.0.1:${addr.port}`),
    500
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const local = server.address();
  if (!local || typeof local === "string") {
    throw new Error("Missing loopback address");
  }
  writeFileSync(`${out}.tmp`, JSON.stringify({ port: local.port, token }), {
    flag: "wx",
    mode: 0o600,
  });
  renameSync(`${out}.tmp`, out);
  const cleanup = () => process.exit(0);
  setTimeout(cleanup, 1_800_000);
  process.once("SIGTERM", cleanup);
  process.once("SIGINT", cleanup);
  console.log(out);
}
run().catch(() => {
  console.error("Local fixture failed");
  process.exit(1);
});
