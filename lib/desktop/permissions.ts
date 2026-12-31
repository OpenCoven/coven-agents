import "server-only";

import { z } from "zod";
import { DAYTONA_NOVNC_PORT } from "@/lib/runner/daytona/live-view";
import { isCanonicalUuid } from "@/lib/session";

export const DESKTOP_PERMISSIONS = ["view", "control"] as const;

export type Permission = (typeof DESKTOP_PERMISSIONS)[number];

export const DESKTOP_VIEW_PORT = 6081;
export const DESKTOP_CONTROL_PORT = DAYTONA_NOVNC_PORT;

export const DESKTOP_ERROR_CODES = {
  unavailable: "desktop_unavailable",
} as const;

export const DESKTOP_GRANT_REQUEST_SCHEMA = z.strictObject({
  accountId: z.string(),
  generation: z.number().int().positive(),
  id: z.string(),
  permission: z.enum(DESKTOP_PERMISSIONS),
});

export const DESKTOP_RENEWAL_SCHEMA = z.strictObject({
  grant: z.string().regex(/^[\w-]{43}$/u),
});

export type DesktopGrantRequest = z.infer<typeof DESKTOP_GRANT_REQUEST_SCHEMA>;

export function parseControlAccountAllowlist(
  raw: string | undefined,
  permitted: ReadonlySet<string>
): Set<string> {
  if (raw === undefined) {
    return new Set();
  }
  const entries = raw.split(",").map((id) => id.trim());
  const controllers = new Set<string>();
  for (const id of entries) {
    if (!(isCanonicalUuid(id) && permitted.has(id))) {
      throw new Error("Invalid desktop control allowlist");
    }
    controllers.add(id);
  }
  return controllers;
}
