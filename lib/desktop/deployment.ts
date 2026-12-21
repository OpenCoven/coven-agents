import "server-only";

import { createServer } from "node:http";
import { readWorkOSTokenConfiguration } from "@/lib/auth/workos-access-token";
import { daytonaRunnerConfiguration } from "@/lib/runner/daytona/client";
import { DAYTONA_DEFAULT_API_URL } from "@/lib/runner/daytona/config";
import { isDesktopGeneration } from "@/lib/runner/daytona/image";
import { daytonaSandboxConfiguration } from "@/lib/runner/daytona/sandbox";
import { isCanonicalUuid } from "@/lib/session";
import type { desktopGateway } from "./gateway";

export function validDatabase(value?: string) {
  if (!value) {
    return false;
  }
  const url = new URL(value);
  return (
    (url.protocol === "postgres:" || url.protocol === "postgresql:") &&
    !!url.hostname &&
    !!url.username &&
    url.pathname.length > 1 &&
    !url.hash &&
    !url.searchParams.has("ssl") &&
    url.searchParams.getAll("sslmode").length === 1 &&
    url.searchParams.get("sslmode") === "verify-full"
  );
}

export function desktopConfiguration(env: NodeJS.ProcessEnv) {
  const config = readWorkOSTokenConfiguration(env);
  const issuerMode = env.DESKTOP_WORKOS_ISSUER_MODE ?? "client";
  const permitted = new Set(
    (env.DESKTOP_ACCOUNT_IDS ?? "").split(",").map((id) => id.trim())
  );
  const domain = env.DESKTOP_PREVIEW_DOMAIN ?? "proxy.daytona.work";
  const runnerPolicy = daytonaSandboxConfiguration(env);
  const daytona = daytonaRunnerConfiguration(env);
  if (
    !config ||
    (issuerMode !== "client" && issuerMode !== "legacy") ||
    env.WORKOS_AUTH_ENABLED !== "1" ||
    env.DESKTOP_ENABLED !== "1" ||
    env.NODE_TLS_REJECT_UNAUTHORIZED === "0" ||
    env.DAYTONA_OTEL_ENABLED === "true" ||
    env.DAYTONA_EXPERIMENTAL_OTEL_ENABLED === "true" ||
    daytona.apiUrl !== DAYTONA_DEFAULT_API_URL ||
    !runnerPolicy.domainAllowList ||
    !isDesktopGeneration(daytona.snapshotName) ||
    daytona.snapshotName !== env.DESKTOP_SNAPSHOT ||
    !validDatabase(env.POSTGRES_URL) ||
    ![...permitted].every(isCanonicalUuid) ||
    domain.length > 253 ||
    !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u.test(domain)
  ) {
    throw new Error("Invalid desktop configuration");
  }
  return { config, domain, issuerMode, permitted, runnerPolicy } as const;
}

// Keep probes off the application listener. Coalesce slow DB checks even
// after the response deadline to prevent a failing DB building a query queue.
export function desktopProbes(
  check: () => Promise<void>,
  budgetMs = 2000,
  metrics?: ReturnType<typeof desktopGateway>["metrics"]
) {
  let pending: Promise<boolean> | undefined;
  const ready = async () => {
    pending ??= Promise.resolve()
      .then(check)
      .then(
        () => true,
        () => false
      )
      .finally(() => {
        pending = undefined;
      });
    const timeout = Promise.withResolvers<boolean>();
    const timer = setTimeout(() => timeout.resolve(false), budgetMs);
    try {
      return await Promise.race([pending, timeout.promise]);
    } finally {
      clearTimeout(timer);
    }
  };
  const server = createServer(
    { headersTimeout: 5000, requestTimeout: 5000 },
    async (request, response) => {
      const headers = {
        "Cache-Control": "no-store",
        "Content-Type": "application/json",
      };
      if (
        request.method !== "GET" ||
        request.socket.remoteAddress !== "127.0.0.1" ||
        request.headers.host !== `127.0.0.1:${request.socket.localPort}` ||
        request.headers.origin !== undefined ||
        request.headers.authorization !== undefined ||
        request.headers.cookie !== undefined ||
        request.headers.forwarded !== undefined ||
        request.headers["x-forwarded-for"] !== undefined ||
        (request.url !== "/healthz" &&
          request.url !== "/readyz" &&
          !(metrics && request.url === "/metrics"))
      ) {
        response.writeHead(404, headers).end();
        return;
      }
      if (metrics && request.url === "/metrics") {
        response.writeHead(200, headers).end(JSON.stringify(metrics()));
        return;
      }
      const ok =
        request.url === "/healthz" ||
        (!metrics?.().draining && (await ready()) && !metrics?.().draining);
      response.writeHead(ok ? 200 : 503, headers).end(JSON.stringify({ ok }));
    }
  );
  server.maxConnections = 8;
  return server;
}
