import { and, eq, isNotNull } from "drizzle-orm";
import {
  createWorkOSAccessTokenVerifier,
  fetchVerifiedWorkOSUser,
  readWorkOSTokenConfiguration,
} from "@/lib/auth/workos-access-token";
import { databaseFor } from "@/lib/db/access";
import { findDesktopAccountsByEmail } from "@/lib/db/queries";
import { runnerAgent } from "@/lib/db/schema";
import { DesktopAccess, workOSSessionExpiry } from "@/lib/desktop/access";
import { desktopGateway } from "@/lib/desktop/gateway";
import { daytonaClient } from "@/lib/runner/daytona/client";
import { isCanonicalUuid } from "@/lib/session";

function start() {
  const config = readWorkOSTokenConfiguration(process.env);
  const issuerMode = process.env.DESKTOP_WORKOS_ISSUER_MODE ?? "client";
  const permitted = new Set(
    (process.env.DESKTOP_ACCOUNT_IDS ?? "").split(",").map((id) => id.trim())
  );
  const domain = process.env.DESKTOP_PREVIEW_DOMAIN ?? "proxy.daytona.work";
  if (
    !config ||
    (issuerMode !== "client" && issuerMode !== "legacy") ||
    process.env.WORKOS_AUTH_ENABLED !== "1" ||
    process.env.DESKTOP_ENABLED !== "1" ||
    !process.env.POSTGRES_URL?.trim() ||
    ![...permitted].every(isCanonicalUuid) ||
    !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/u.test(domain)
  ) {
    throw new Error("Invalid desktop configuration");
  }
  const client = daytonaClient();
  const access = new DesktopAccess({
    accounts: findDesktopAccountsByEmail,
    agents: (session, id) =>
      databaseFor(session)
        .select({
          daytonaSandboxId: runnerAgent.daytonaSandboxId,
          id: runnerAgent.id,
          name: runnerAgent.name,
          pinnedSandboxGeneration: runnerAgent.pinnedSandboxGeneration,
          pinnedSandboxId: runnerAgent.pinnedSandboxId,
          sandboxGeneration: runnerAgent.sandboxGeneration,
          sandboxLifecycle: runnerAgent.sandboxLifecycle,
          sandboxTrust: runnerAgent.sandboxTrust,
          tenant: runnerAgent.tenant,
        })
        .from(runnerAgent)
        .where(
          and(
            eq(runnerAgent.tenant, session.tenant),
            isNotNull(runnerAgent.daytonaSandboxId),
            id ? eq(runnerAgent.id, id) : undefined
          )
        ),
    permitted: (id) => permitted.has(id),
    sandbox: (id) => client.get(id),
    sessionExpiry: (user, session) =>
      workOSSessionExpiry(config.apiKey, user, session),
    user: (id) => fetchVerifiedWorkOSUser(id, config),
    verify: createWorkOSAccessTokenVerifier(config, { issuerMode }),
  });
  desktopGateway(access, domain).listen(3047, "127.0.0.1");
}

try {
  start();
} catch {
  console.error("Desktop gateway disabled or configuration unavailable.");
  process.exitCode = 1;
}
