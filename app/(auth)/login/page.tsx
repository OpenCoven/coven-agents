import { Suspense } from "react";
import { auth, signOut } from "@/app/(auth)/auth";
import { GithubSignInWithCallback } from "@/components/chat/github-sign-in";
import { Button } from "@/components/ui/button";
import { applicationPath } from "@/lib/application-path";
import { isAllowedIdentity, readBetaGate } from "@/lib/beta";

async function signOutToLogin() {
  "use server";
  await signOut({
    redirectTo: applicationPath("/login", process.env.NEXT_PUBLIC_BASE_PATH),
  });
}

export default function Page(props: PageProps<"/login">) {
  return (
    <Suspense fallback={null}>
      <LoginContent {...props} />
    </Suspense>
  );
}

async function LoginContent({ searchParams }: PageProps<"/login">) {
  const betaRedirect = (await searchParams).beta === "1";
  if (betaRedirect) {
    const session = await auth();
    if (
      session?.user &&
      !isAllowedIdentity(
        readBetaGate({
          BETA_ALLOWLIST: process.env.BETA_ALLOWLIST,
          BETA_CAMPAIGN_ENABLED: process.env.BETA_CAMPAIGN_ENABLED,
          BETA_MODE: process.env.BETA_MODE,
        }),
        session.user.email
      )
    ) {
      return (
        <>
          <h1 className="font-semibold text-2xl tracking-tight">
            You’re signed in
          </h1>
          <p className="text-muted-foreground text-sm">
            This account doesn’t have beta access yet.
          </p>
          <form action={signOutToLogin}>
            <Button type="submit" variant="outline">
              Sign out
            </Button>
          </form>
        </>
      );
    }
  }
  return (
    <>
      {betaRedirect && (
        <p className="mb-1 font-medium text-[11px] text-[var(--oc-accent)] uppercase tracking-[0.14em]">
          Closed beta
        </p>
      )}

      <h1 className="font-semibold text-2xl tracking-tight">
        Create or access your account
      </h1>
      <p className="text-muted-foreground text-sm">
        {process.env.WORKOS_AUTH_ENABLED === "1"
          ? "Continue with WorkOS to sign in or request access. Joining the waitlist does not start an agent or grant execution access."
          : "Continue with GitHub. New accounts start with guest access, and signing in never starts an agent or a run. Sandbox warming begins only from an authenticated subscriber console."}
      </p>
      {/* The boundary, stated where a stranger first meets the product. Set
          as a rule with a mark rather than loose fine print so it reads as a
          guarantee, not a disclaimer. */}
      <p className="flex items-center gap-2.5 border-border border-t pt-4 font-mono text-[11px] text-muted-foreground">
        <span
          aria-hidden="true"
          className="size-1.5 shrink-0 rounded-full"
          style={{ background: "var(--oc-accent)" }}
        />
        Agents run in isolated Daytona sandboxes — never on your machine.
      </p>

      <div className="pt-2">
        <Suspense fallback={null}>
          <GithubSignInWithCallback
            provider={
              process.env.WORKOS_AUTH_ENABLED === "1" ? "workos" : "github"
            }
          />
        </Suspense>
      </div>
    </>
  );
}
