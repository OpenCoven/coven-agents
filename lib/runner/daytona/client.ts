import "server-only";

import { Daytona, type DaytonaConfig, type Sandbox } from "@daytona/sdk";
import {
  DAYTONA_MIN_REQUEST_TIMEOUT_MS,
  type DaytonaSnapshotConfiguration,
  daytonaRequestTimeout,
  daytonaSnapshotConfiguration,
} from "./config";
import { daytonaClientConfiguration } from "./image";
import {
  classifyDaytonaProviderError,
  DaytonaSandboxLifecycleError,
} from "./sandbox";

export type DaytonaRunnerConfiguration = DaytonaSnapshotConfiguration &
  Readonly<{ requestTimeoutMs: number }>;

export type DaytonaClientFactory = (configuration: DaytonaConfig) => Daytona;

let cachedClient: Daytona | undefined;

/**
 * Uses Task 5's validation for the API endpoint, key, target, and snapshot.
 * It intentionally returns configuration only; callers must not log it.
 */
export function daytonaRunnerConfiguration(
  environment: NodeJS.ProcessEnv = process.env
): DaytonaRunnerConfiguration {
  return {
    ...daytonaSnapshotConfiguration(environment),
    requestTimeoutMs: daytonaRequestTimeout(environment),
  };
}

export function daytonaRunnerClientConfiguration(
  configuration: DaytonaRunnerConfiguration
): DaytonaConfig {
  return {
    ...daytonaClientConfiguration(configuration),
    requestTimeoutMs: configuration.requestTimeoutMs,
  };
}

/**
 * Daytona.get can also return a 404 while resolving an existing sandbox's
 * toolbox URL. Only the control-plane metadata endpoint can confirm absence.
 */
export class DaytonaRunnerClient extends Daytona {
  private readonly runnerConfiguration: DaytonaRunnerConfiguration;

  constructor(runnerConfiguration: DaytonaRunnerConfiguration) {
    super(daytonaRunnerClientConfiguration(runnerConfiguration));
    this.runnerConfiguration = runnerConfiguration;
  }

  override async get(identifier: string): Promise<Sandbox> {
    const deadline = Date.now() + this.runnerConfiguration.requestTimeoutMs;
    try {
      return await super.get(identifier);
    } catch (error) {
      if (classifyDaytonaProviderError(error) !== "not_found") {
        throw error;
      }
      if (await this.confirmSandboxAbsence(identifier, deadline)) {
        throw error;
      }
      // biome-ignore lint/style/useErrorCause: The provider error may carry untrusted or sensitive details.
      throw new DaytonaSandboxLifecycleError(
        "Daytona sandbox absence could not be confirmed.",
        { retryable: true }
      );
    }
  }

  private async confirmSandboxAbsence(
    identifier: string,
    deadline: number
  ): Promise<boolean> {
    const remainingMs = deadline - Date.now();
    const segment = encodeURIComponent(identifier);
    if (remainingMs <= 0 || !segment || segment === "." || segment === "..") {
      return false;
    }
    try {
      const endpoint = new URL(this.runnerConfiguration.apiUrl);
      if (
        endpoint.hash ||
        endpoint.search ||
        endpoint.username ||
        endpoint.password
      ) {
        return false;
      }
      endpoint.pathname = `${endpoint.pathname.replace(/\/+$/u, "")}/sandbox/${segment}`;
      const response = await fetch(endpoint, {
        cache: "no-store",
        headers: { Authorization: `Bearer ${this.runnerConfiguration.apiKey}` },
        redirect: "error",
        signal: AbortSignal.timeout(remainingMs),
      });
      await response.body?.cancel();
      return response.status === 404 || response.status === 410;
    } catch {
      return false;
    }
  }
}

/**
 * Returns the process-wide SDK client. Supplying a factory bypasses the cache,
 * keeping provider tests and explicitly isolated callers injectable.
 */
export function daytonaClient(
  environment: NodeJS.ProcessEnv = process.env,
  factory?: DaytonaClientFactory
): Daytona {
  const configuration = daytonaRunnerConfiguration(environment);
  if (factory) {
    return factory(daytonaRunnerClientConfiguration(configuration));
  }
  cachedClient ??= new DaytonaRunnerClient(configuration);
  return cachedClient;
}

export function daytonaClientForDeadline(
  deadline: number,
  options: Readonly<{
    environment?: NodeJS.ProcessEnv;
    factory?: DaytonaClientFactory;
    now?: () => number;
  }> = {}
): Daytona {
  const environment = options.environment ?? process.env;
  const configuration = daytonaRunnerConfiguration(environment);
  const remainingMs = deadline - (options.now ?? Date.now)();
  if (remainingMs <= 0) {
    throw new Error("Daytona request deadline has elapsed.");
  }
  const requestTimeoutMs = Math.min(
    configuration.requestTimeoutMs,
    Math.max(DAYTONA_MIN_REQUEST_TIMEOUT_MS, Math.ceil(remainingMs))
  );
  const boundedConfiguration = { ...configuration, requestTimeoutMs };
  return options.factory
    ? options.factory(daytonaRunnerClientConfiguration(boundedConfiguration))
    : new DaytonaRunnerClient(boundedConfiguration);
}

/** Test-only cache reset; production code must retain one client per process. */
export function resetDaytonaClientForTest(): void {
  cachedClient = undefined;
}
