import { runSandboxBindingSchema } from "@opencoven/agent-contracts";
import { z } from "zod";
import { validDatabase } from "@/lib/desktop/deployment";
import { isCanonicalUuid } from "@/lib/session";

const tuple = runSandboxBindingSchema.extend({
  accountId: z.string().refine(isCanonicalUuid),
  agentId: z.string().refine(isCanonicalUuid),
});

async function main() {
  const [, , mode] = process.argv;
  if (
    process.argv.length !== 3 ||
    (mode !== "--check" && mode !== "--reserve") ||
    !validDatabase(process.env.POSTGRES_URL) ||
    process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0" ||
    process.env.DESKTOP_ENABLED === "1"
  ) {
    throw new Error("Invalid reservation configuration");
  }
  const input = tuple.parse(JSON.parse(process.env.DESKTOP_ASSIGNMENT ?? ""));
  const { reserveDesktop } = await import("@/lib/db/queries");
  if (!(await reserveDesktop(input, mode === "--reserve"))) {
    throw new Error("Ineligible assignment");
  }
  console.log(
    mode === "--check"
      ? "Desktop reservation check passed. No changes made."
      : "Desktop reserved until decommission."
  );
}

main()
  .then(() => process.exit(0))
  .catch(() => {
    console.error(
      "Desktop reservation refused. Check mode, assignment, database role and lifecycle."
    );
    process.exit(1);
  });
