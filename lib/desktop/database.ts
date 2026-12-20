import "server-only";
import { and, eq, isNotNull } from "drizzle-orm";
import { databaseFor } from "@/lib/db/access";
import {
  desktopAgentProjection,
  findDesktopAccountsByEmail,
} from "@/lib/db/queries";
import { runnerAgent } from "@/lib/db/schema";
import type { DesktopDependencies } from "./access";

// Loaded only after the service has validated its restricted connection.
export const desktopReaders: Pick<DesktopDependencies, "accounts" | "agents"> =
  {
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
  };
