import { once } from "node:events";
import { and, eq, isNotNull } from "drizzle-orm";
import {
  createWorkOSAccessTokenVerifier,
  fetchVerifiedWorkOSUser,
} from "@/lib/auth/workos-access-token";
import { runnerAgent } from "@/lib/db/schema";
import { DesktopAccess, workOSSessionExpiry } from "@/lib/desktop/access";
import { desktopConfiguration, desktopProbes } from "@/lib/desktop/deployment";
import { desktopGateway } from "@/lib/desktop/gateway";
import { daytonaClient } from "@/lib/runner/daytona/client";

async function start() {
  const { config, issuerMode, permitted, domain, runnerPolicy } =
    desktopConfiguration(process.env);
  if (process.argv.length === 3 && process.argv[2] === "--check") {
    console.log("Desktop configuration valid. No live dependencies checked.");
    return;
  }
  if (process.argv.length !== 2) {
    throw new Error("Invalid arguments");
  }
  // Validate first and contain database initialization errors, including malformed URLs.
  const { databaseFor } = await import("@/lib/db/access");
  const {
    checkDesktopDatabase,
    desktopAgentProjection,
    findDesktopAccountsByEmail,
  } = await import("@/lib/db/queries");
  const client = daytonaClient();
  const access = new DesktopAccess({
    accounts: findDesktopAccountsByEmail,
    agents: (session, id) =>
      databaseFor(session)
        .select(desktopAgentProjection)
        .from(runnerAgent)
        .where(
          and(
            eq(runnerAgent.tenant, session.tenant),
            isNotNull(runnerAgent.daytonaSandboxId),
            id ? eq(runnerAgent.id, id) : undefined
          )
        ),
    permitted: (id) => permitted.has(id),
    runnerPolicy,
    sandbox: (id) => client.get(id),
    sessionExpiry: (user, session) =>
      workOSSessionExpiry(config.apiKey, user, session),
    user: (id) => fetchVerifiedWorkOSUser(id, config),
    verify: createWorkOSAccessTokenVerifier(config, { issuerMode }),
  });
  const gateway = desktopGateway(access, domain);
  const probes = desktopProbes(checkDesktopDatabase);
  gateway.listen(3047, "127.0.0.1");
  await once(gateway, "listening");
  probes.listen(3048, "127.0.0.1");
  await once(probes, "listening");
}

start().catch(() => {
  console.error("Desktop gateway disabled or configuration unavailable.");
  process.exit(1);
});
