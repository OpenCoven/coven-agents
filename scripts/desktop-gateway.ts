import { once } from "node:events";
import {
  createWorkOSAccessTokenVerifier,
  fetchVerifiedWorkOSUser,
} from "@/lib/auth/workos-access-token";
import { DesktopAccess, workOSSessionExpiry } from "@/lib/desktop/access";
import {
  desktopConfiguration,
  desktopProbes,
  pilotReadiness,
} from "@/lib/desktop/deployment";
import { desktopGateway } from "@/lib/desktop/gateway";
import { daytonaClient } from "@/lib/runner/daytona/client";

async function start() {
  if (
    process.argv[2] === "--preflight" &&
    (process.argv.length === 3 ||
      (process.argv.length === 4 && process.argv[3] === "--probes"))
  ) {
    const report = await pilotReadiness(
      process.env,
      process.argv[3] === "--probes"
    );
    console.log(JSON.stringify(report, null, 2));
    if (!report.configurationValid || report.gatewayReady === false) {
      process.exitCode = 1;
    }
    return;
  }
  const { config, controllers, issuerMode, permitted, domain, runnerPolicy } =
    desktopConfiguration(process.env);
  if (process.argv.length === 3 && process.argv[2] === "--check") {
    console.log("Desktop configuration valid. No live dependencies checked.");
    return;
  }
  if (process.argv.length !== 2) {
    throw new Error("Invalid arguments");
  }
  // Validate first and contain database initialization errors, including malformed URLs.
  const { desktopReaders } = await import("@/lib/desktop/database");
  const { checkDesktopDatabase } = await import("@/lib/db/queries");
  await checkDesktopDatabase();
  const client = daytonaClient();
  const access = new DesktopAccess({
    ...desktopReaders,
    canControl: (id) => controllers.has(id),
    permitted: (id) => permitted.has(id),
    runnerPolicy,
    sandbox: (id) => client.get(id),
    sessionExpiry: (user, session) =>
      workOSSessionExpiry(config.apiKey, user, session),
    user: (id) => fetchVerifiedWorkOSUser(id, config),
    verify: createWorkOSAccessTokenVerifier(config, { issuerMode }),
  });
  const gateway = desktopGateway(access, domain);
  const probes = desktopProbes(checkDesktopDatabase, 2000, gateway.metrics);
  gateway.listen(3047, "127.0.0.1");
  await once(gateway, "listening");
  probes.listen(3048, "127.0.0.1");
  await once(probes, "listening");
  let stopping = false;
  const stop = (graceMs: number) => {
    if (stopping) {
      process.exit(0);
    }
    stopping = true;
    gateway.drain(graceMs).then(() => {
      probes.close();
      probes.closeAllConnections();
      process.exit(0);
    });
  };
  process.on("SIGTERM", () => stop(5000));
  process.on("SIGINT", () => stop(0));
}

start().catch(() => {
  console.error("Desktop gateway disabled or configuration unavailable.");
  process.exit(1);
});
