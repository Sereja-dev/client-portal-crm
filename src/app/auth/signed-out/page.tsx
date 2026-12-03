import { parseSearchParam, type RawSearchParams } from "@/lib/list-params";
import { AuthShell } from "@/components/auth/auth-shell";
import { Button } from "@/components/ui/button";
import { retrySignOutAction } from "./actions";

/**
 * Sign-out-reliability correction — a review found several Google
 * auth/invitation rejection branches in src/app/auth/callback/route.ts
 * calling supabase.auth.signOut() and then unconditionally redirecting
 * to /login, /signup, or a /signup?invitationToken=... URL — all three
 * redirect ANY already-authenticated visitor straight to /dashboard
 * (`if (user) redirect(...)`), where a zero-membership identity's
 * resolveActiveOrganizationId() fallback (src/lib/current-user.ts)
 * silently provisions a generic-named workspace. signOut() is not
 * guaranteed to succeed, so those branches could not safely assume the
 * visitor was actually gone before sending them to a page built on that
 * assumption.
 *
 * This page is the safe landing spot for exactly that uncertain case —
 * reached only when attemptLocalSignOutAndVerify()
 * (src/lib/auth/verified-sign-out.ts) could NOT confirm the session was
 * cleared. Deliberately has no guard of its own (no "if (user) redirect"
 * check, no membership check, no provisioning call of any kind) — it is
 * just a static, honest message plus a manual retry button
 * (retrySignOutAction, ./actions.ts), never an automatic redirect loop.
 * Reachable by an unauthenticated visitor too (harmless: the retry
 * button's own signOut() call is then just a no-op before landing on
 * /login normally).
 */
export default async function SignedOutPage({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const resolvedSearchParams = await searchParams;
  // parseSearchParam() returns "" for an absent key, never undefined, so
  // a bare `??` here would never fall through — confirmed the hard way,
  // by this page's own test rendering an empty leading sentence.
  const toastMessage = parseSearchParam(resolvedSearchParams.toast);
  const message = toastMessage || "Something went wrong finishing sign-in.";

  return (
    <AuthShell cardClassName="max-w-[480px]">
      <h1 className="mb-3 text-3xl font-semibold tracking-tight text-text-primary sm:text-4xl">
        We couldn&apos;t finish that
      </h1>
      <p className="text-text-secondary mb-6 text-sm">
        {message} We also couldn&apos;t confirm your browser was fully signed out — please try signing out again
        below before continuing.
      </p>
      <form action={retrySignOutAction}>
        <Button type="submit" variant="secondary" className="w-full">
          Sign out and try again
        </Button>
      </form>
    </AuthShell>
  );
}
