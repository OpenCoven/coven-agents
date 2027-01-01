import "server-only";

import { randomBytes } from "node:crypto";
import { decodeJwt } from "jose";
import { z } from "zod";
import { validAuthVersion } from "@/lib/auth/session-revocation";
import {
  bearerAccessToken,
  type WorkOSAccessTokenVerifier,
  type WorkOSUserResult,
} from "@/lib/auth/workos-access-token";
import {
  uniqueVerifiedOwner,
  type WorkOSOwnerAccount,
} from "@/lib/auth/workos-owner";
import type { runnerAgent } from "@/lib/db/schema";
import {
  daytonaSandboxLabels,
  daytonaSandboxName,
} from "@/lib/runner/daytona/names";
import {
  assertDaytonaCredentialBoundary,
  boundSandboxPolicyMatches,
  type DaytonaSandboxConfiguration,
  daytonaSandboxConfigurationIdentity,
} from "@/lib/runner/daytona/sandbox";
import {
  isCanonicalUuid,
  type SubscriberSession,
  toSession,
} from "@/lib/session";
import { isSubscribedAt } from "@/lib/subscription";
import {
  canControlDesktopAccount,
  isDesktopPermissionAuthorized,
  type Permission,
  previewPortForPermission,
} from "./permissions";

export type { Permission } from "./permissions";

type Agent = Pick<
  typeof runnerAgent.$inferSelect,
  | "id"
  | "name"
  | "tenant"
  | "sandboxGeneration"
  | "sandboxLifecycle"
  | "sandboxTrust"
  | "daytonaSandboxId"
  | "desktopState"
  | "warmStatus"
  | "pinnedSandboxId"
  | "pinnedSandboxGeneration"
> & { busy: boolean };

type Sandbox = Parameters<typeof boundSandboxPolicyMatches>[0] & {
  id: string;
  name: string;
  public: boolean;
  state?: string;
  desiredState?: string;
  computerUse: { getStatus: () => Promise<{ status?: string }> };
  getSignedPreviewUrl: (
    port: number,
    seconds: number
  ) => Promise<{ url: string; sandboxId?: string; port?: number }>;
};

export type DesktopDependencies = {
  runnerPolicy: DaytonaSandboxConfiguration;
  verify: WorkOSAccessTokenVerifier;
  user: (id: string) => Promise<WorkOSUserResult>;
  sessionExpiry: (userId: string, sessionId: string) => Promise<number>;
  accounts: (email: string) => Promise<readonly WorkOSOwnerAccount[]>;
  canControl?: (accountId: string) => boolean;
  permitted: (accountId: string) => boolean;
  agents: (
    session: SubscriberSession,
    agentId?: string
  ) => Promise<readonly Agent[]>;
  sandbox: (id: string) => Promise<Sandbox>;
};

type Identity = { userId: string; sessionId: string; tokenExpiry: number };
type Owner = Identity & {
  accountId: string;
  authVersion: number;
  email: string;
  deadline: number;
  subscribed: boolean;
};

export type DesktopLease = Owner & {
  permission: Permission;
  id: string;
  sandboxId: string;
  generation: number;
};

export class Refusal extends Error {
  readonly status: number;
  constructor(status: number) {
    super("Desktop access refused");
    this.status = status;
  }
}

export function sameDesktop(a: DesktopLease, b: DesktopLease) {
  return (
    a.permission === b.permission &&
    a.userId === b.userId &&
    a.sessionId === b.sessionId &&
    a.email === b.email &&
    a.accountId === b.accountId &&
    a.authVersion === b.authVersion &&
    a.id === b.id &&
    a.sandboxId === b.sandboxId &&
    a.generation === b.generation
  );
}

const sessions = z.object({
  data: z.array(
    z.object({
      ended_at: z.unknown().optional(),
      expires_at: z.iso.datetime({ offset: true }),
      id: z.string(),
      impersonator: z.unknown().optional(),
      status: z.string(),
      user_id: z.string(),
    })
  ),
});

// WorkOS JWT signatures remain valid after a logout. Only a live session
// for the same user may open or keep a connection. Missing entries fail closed.
export async function workOSSessionExpiry(
  apiKey: string,
  userId: string,
  sessionId: string,
  request = fetch
) {
  const result = await request(
    `https://api.workos.com/user_management/users/${encodeURIComponent(userId)}/sessions?limit=100`,
    {
      cache: "no-store",
      headers: { authorization: `Bearer ${apiKey}` },
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    }
  );
  if (!result.ok) {
    throw new Refusal(503);
  }
  const session = sessions
    .parse(await result.json())
    .data.find(
      (row) =>
        row.id === sessionId &&
        row.user_id === userId &&
        (row.ended_at === null || row.ended_at === undefined) &&
        (row.impersonator === null || row.impersonator === undefined) &&
        row.status === "active"
    );
  return session ? Date.parse(session.expires_at) : 0;
}

async function inspect(
  deps: DesktopDependencies,
  tenant: string,
  agent: Agent
) {
  if (
    agent.desktopState !== "reserved" ||
    agent.warmStatus !== "ready" ||
    agent.busy !== false ||
    agent.tenant !== tenant ||
    !agent.daytonaSandboxId ||
    agent.sandboxTrust !== "unrestricted" ||
    agent.sandboxLifecycle !== "ready" ||
    agent.daytonaSandboxId !== agent.pinnedSandboxId ||
    agent.sandboxGeneration !== agent.pinnedSandboxGeneration
  ) {
    return { status: "unavailable" } as const;
  }
  const sandbox = await deps.sandbox(agent.daytonaSandboxId);
  const labels = {
    ...daytonaSandboxLabels(tenant, agent.id),
    sandboxGeneration: String(agent.sandboxGeneration),
  };
  if (
    sandbox.id !== agent.daytonaSandboxId ||
    sandbox.public !== false ||
    sandbox.name !== daytonaSandboxName(tenant, agent.id) ||
    !Object.entries(labels).every(
      ([key, value]) => sandbox.labels?.[key] === value
    )
  ) {
    return { status: "unavailable" } as const;
  }
  assertDaytonaCredentialBoundary(sandbox);
  switch (sandbox.state) {
    case "archived":
    case "stopped":
    case "paused":
      return { status: "sleeping" } as const;
    case "starting":
    case "resuming":
    case "creating":
    case "restoring":
      return { status: "starting" } as const;
    case "started":
      if (sandbox.desiredState && sandbox.desiredState !== "started") {
        return { status: "unavailable" } as const;
      }
      if (sandbox.snapshot !== deps.runnerPolicy.snapshotName) {
        return {
          status: sandbox.snapshot ? "headless" : "unavailable",
        } as const;
      }
      if (
        !boundSandboxPolicyMatches(sandbox, deps.runnerPolicy) ||
        daytonaSandboxConfigurationIdentity(sandbox, deps.runnerPolicy) !==
          "current"
      ) {
        return { status: "unavailable" } as const;
      }
      // Metadata only. Toolbox requests may refresh the inactivity clock.
      return { sandbox, status: "ready" } as const;
    default:
      return { status: "unavailable" } as const;
  }
}

const GRANT_MS = 30_000;
const LEASE_MS = 300_000;
const MAX_GRANTS = 512;

// Single process by design. Restarting invalidates all outstanding grants.
// Store only verified identity and immutable binding, never an access token.
export class DesktopAccess {
  private readonly grants = new Map<
    string,
    { expires: number; lease: DesktopLease }
  >();
  private readonly deps: DesktopDependencies;
  constructor(deps: DesktopDependencies) {
    this.deps = deps;
  }

  private async resolve(identity: Identity): Promise<Owner> {
    if (!(identity.tokenExpiry > Date.now())) {
      throw new Refusal(401);
    }
    const [user, sessionExpiry] = await Promise.all([
      this.deps.user(identity.userId),
      this.deps.sessionExpiry(identity.userId, identity.sessionId),
    ]);
    if (user.kind !== "verified") {
      throw new Refusal(user.kind === "rejected" ? 401 : 503);
    }
    if (!(sessionExpiry > Date.now())) {
      throw new Refusal(401);
    }
    const accounts = await this.deps.accounts(user.email);
    const account = uniqueVerifiedOwner(accounts);
    if (
      !account ||
      !validAuthVersion(account.authVersion) ||
      !isCanonicalUuid(account.id) ||
      !this.deps.permitted(account.id)
    ) {
      throw new Refusal(403);
    }
    const subscribed = isSubscribedAt(account, new Date());
    return {
      accountId: account.id,
      authVersion: account.authVersion,
      deadline: Math.min(
        identity.tokenExpiry,
        sessionExpiry,
        account.subscribedUntil?.getTime() ?? 0
      ),
      email: user.email,
      sessionId: identity.sessionId,
      subscribed,
      tokenExpiry: identity.tokenExpiry,
      userId: identity.userId,
    };
  }

  async authenticate(request: Request) {
    const token = bearerAccessToken(request);
    if (!token) {
      throw new Refusal(401);
    }
    const verified = await this.deps.verify(token);
    if (verified.kind !== "verified") {
      throw new Refusal(verified.kind === "rejected" ? 401 : 503);
    }
    // The verifier has validated this exact token's signature and required exp.
    const tokenExpiry = (decodeJwt(token).exp ?? 0) * 1000;
    return this.resolve({ ...verified, tokenExpiry });
  }

  async list(owner: Owner) {
    const { accountId, email, subscribed } = owner;
    const session = toSession({
      id: accountId,
      type: subscribed ? "subscriber" : "demo",
    });
    const { tenant } = session;
    const agents =
      session.kind === "subscriber" ? await this.deps.agents(session) : [];
    const machines = await Promise.all(
      agents
        .filter((agent) => agent.tenant === tenant && agent.daytonaSandboxId)
        .map(async (agent) => {
          const { status } = await inspect(this.deps, tenant, agent).catch(
            () => ({ status: "unavailable" })
          );
          return {
            canControl: canControlDesktopAccount(
              accountId,
              this.deps.canControl
            ),
            generation: agent.sandboxGeneration,
            id: agent.id,
            name: agent.name,
            status,
          };
        })
    );
    if (owner.tokenExpiry <= Date.now()) {
      throw new Refusal(401);
    }
    if (subscribed && owner.deadline <= Date.now()) {
      throw new Refusal(403);
    }
    return { accountId, email, machines, subscribed };
  }

  private async target(owner: Owner, id: string, permission: Permission) {
    if (
      !(
        isDesktopPermissionAuthorized({
          accountId: owner.accountId,
          canControl: this.deps.canControl,
          permission,
          subscribed: owner.subscribed,
        }) && isCanonicalUuid(id)
      )
    ) {
      throw new Refusal(403);
    }
    const session = toSession({ id: owner.accountId, type: "subscriber" });
    if (session.kind !== "subscriber") {
      throw new Refusal(403);
    }
    const { tenant } = session;
    const [agent] = await this.deps.agents(session, id);
    if (
      !agent?.daytonaSandboxId ||
      agent.id !== id ||
      agent.tenant !== tenant
    ) {
      throw new Refusal(403);
    }
    const observed = await inspect(this.deps, tenant, agent);
    if (observed.status !== "ready" || owner.deadline <= Date.now()) {
      throw new Refusal(403);
    }
    return {
      lease: {
        ...owner,
        generation: agent.sandboxGeneration,
        id,
        permission,
        sandboxId: agent.daytonaSandboxId,
      },
      sandbox: observed.sandbox,
    };
  }

  async issue(
    owner: Owner,
    input: {
      accountId: string;
      generation: number;
      id: string;
      permission: Permission;
    }
  ) {
    if (input.accountId !== owner.accountId) {
      throw new Refusal(403);
    }
    const { lease } = await this.target(owner, input.id, input.permission);
    if (input.generation !== lease.generation) {
      throw new Refusal(403);
    }
    const now = Date.now();
    for (const [key, item] of this.grants) {
      if (item.expires <= now) {
        this.grants.delete(key);
      }
    }
    if (this.grants.size >= MAX_GRANTS) {
      throw new Refusal(429);
    }
    const grant = randomBytes(32).toString("base64url");
    const expires = Math.min(lease.deadline, now + GRANT_MS);
    this.grants.set(grant, { expires, lease });
    return {
      expiresAt: new Date(expires).toISOString(),
      grant,
      permission: lease.permission,
    };
  }

  async recheck(lease: DesktopLease) {
    if (lease.deadline <= Date.now()) {
      throw new Refusal(401);
    }
    const owner = await this.resolve(lease);
    if (
      lease.accountId !== owner.accountId ||
      lease.authVersion !== owner.authVersion ||
      lease.email !== owner.email
    ) {
      throw new Refusal(403);
    }
    const target = await this.target(owner, lease.id, lease.permission);
    if (!sameDesktop(lease, target.lease)) {
      throw new Refusal(403);
    }
    return {
      deadline: Math.min(lease.deadline, owner.deadline),
      sandbox: target.sandbox,
    };
  }

  async redeem(grant: string, current?: DesktopLease) {
    const item = this.grants.get(grant);
    this.grants.delete(grant); // Consume synchronously, before any await.
    if (
      !item ||
      item.expires <= Date.now() ||
      (current && !sameDesktop(current, item.lease))
    ) {
      throw new Refusal(401);
    }
    const { sandbox, deadline } = await this.recheck(item.lease);
    // Only an explicit new connection may probe computer use. Polling,
    // listing, grant creation and renewal must not keep a machine awake.
    if (!current) {
      const { status } = await sandbox.computerUse.getStatus();
      if (status !== "running" && status !== "active") {
        throw new Refusal(409);
      }
    }
    if (Date.now() >= deadline) {
      throw new Refusal(401);
    }
    const lease = {
      ...item.lease,
      deadline: Math.min(deadline, Date.now() + LEASE_MS),
    };
    return { lease, sandbox };
  }
}

export async function preview(
  sandbox: Sandbox,
  domain: string,
  permission: Permission = "view"
) {
  const port = previewPortForPermission(permission);
  const signed = await sandbox.getSignedPreviewUrl(port, 30);
  if (signed.sandboxId !== sandbox.id || signed.port !== port) {
    throw new Refusal(503);
  }
  const url = new URL(signed.url);
  const [label] = url.hostname.split(".");
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.hash ||
    url.pathname !== "/" ||
    !label.startsWith(`${port}-`) ||
    url.hostname !== `${label}.${domain}`
  ) {
    throw new Refusal(503);
  }
  url.protocol = "wss:";
  url.pathname = "/websockify";
  return url;
}
