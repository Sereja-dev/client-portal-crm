import { redirect } from "next/navigation";
import { getOrCreateUser, hasAnyStaffMembership } from "@/lib/current-user";
import { hasValidGoogleSignupMarker, GoogleSignupMarkerSchemaUnavailableError } from "@/lib/auth/google-signup-completion-gate";
import { sanitizeRedirectPath } from "@/lib/safe-redirect";
import { parseSearchParam, type RawSearchParams } from "@/lib/list-params";
import { AuthShell } from "@/components/auth/auth-shell";
import { Button } from "@/components/ui/button";
import { CompleteSignupForm } from "./complete-signup-form";
import { signOutForCompletionAction } from "./actions";

/**
 * Google staff sign-up — the one page a brand-new Google identity (no
 * invitation, no existing Membership) lands on, from
 * src/app/auth/callback/route.ts. Asks only for the one piece of
 * information Google's own profile can never supply: what to call the
 * workspace.
 *
 * Safe under refresh, a second tab, or revisiting via the back button
 * after already completing: getOrCreateUser() re-establishes who this
 * session actually is (and still redirects to /login if the session is
 * gone, or to /portal if this identity is a Client Portal one — both
 * existing, unchanged behaviors, never duplicated here), and the
 * Membership check below sends anyone who already has a workspace —
 * owner, admin, or member, same as src/app/auth/callback/route.ts's own
 * check — straight to `next` instead of showing the form again. This
 * GET-time check is only the first line of defense; the eligibility
 * check that actually matters is the one completeGoogleSignup
 * (./actions.ts) re-runs immediately before creating anything, since a
 * membership can appear between this render and that submission.
 *
 * Signup-complete provenance correction — a review found this page
 * accepted ANY authenticated, zero-membership, non-Portal session, not
 * only one that had just genuinely completed a real Google round trip
 * (GOOGLE_AUTH_ENABLED never gated this page). The marker check below
 * (see google-signup-completion-gate.ts's own doc comment) closes that
 * specific structural gap without looking up invitations by email or
 * deciding what a session with both a pending invitation and a wish for
 * its own workspace should see — that remains an open product question.
 * A session that reaches here without the marker is most plausibly an
 * invited staff member who confirmed an email/password account but
 * hasn't yet accepted their invitation; it is told to use that
 * invitation link, or to sign out and use the ordinary signup page —
 * never silently given a workspace, and never told anything about
 * whether an invitation actually exists for their email.
 *
 * No-marker screen correction — the no-marker branch below used to link
 * straight to `/signup` with a plain `<Link>`. For this exact session
 * (authenticated, zero-membership), that was not what it looked like:
 * /signup's own `if (user) redirect(...)` guard fires for any
 * authenticated session regardless of membership, landing on /dashboard,
 * where the zero-membership fallback in resolveActiveOrganizationId()
 * (src/lib/current-user.ts) silently provisions a generic-named
 * workspace. The button below instead submits
 * signOutForCompletionAction() (./actions.ts) — a real, explicit,
 * verified sign-out, not a link that merely assumed one.
 */
export default async function CompleteGoogleSignupPage({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const resolvedSearchParams = await searchParams;
  const next = sanitizeRedirectPath(parseSearchParam(resolvedSearchParams.next));

  const user = await getOrCreateUser();

  if (await hasAnyStaffMembership(user.id)) {
    redirect(next);
  }

  let hasMarker: boolean;
  try {
    hasMarker = await hasValidGoogleSignupMarker(user.id);
  } catch (err) {
    if (!(err instanceof GoogleSignupMarkerSchemaUnavailableError)) {
      throw err;
    }
    // Schema-rollout gap, not a statement about this visitor's own
    // eligibility — see GoogleSignupMarkerSchemaUnavailableError's own
    // doc comment. No raw error, no table/schema name, no workspace.
    return (
      <AuthShell cardClassName="max-w-[480px]">
        <h1 className="mb-3 text-3xl font-semibold tracking-tight text-text-primary sm:text-4xl">
          Temporarily unavailable
        </h1>
        <p className="text-text-secondary mb-4 text-sm">
          We can&apos;t finish Google sign-up right now. Please try again shortly, or sign out below and create your
          workspace from the sign-up page instead.
        </p>
        <form action={signOutForCompletionAction}>
          <Button type="submit" variant="secondary" className="w-full">
            Sign out and sign up
          </Button>
        </form>
      </AuthShell>
    );
  }

  if (!hasMarker) {
    return (
      <AuthShell cardClassName="max-w-[480px]">
        <h1 className="mb-3 text-3xl font-semibold tracking-tight text-text-primary sm:text-4xl">
          Nothing to complete here
        </h1>
        <p className="text-text-secondary mb-4 text-sm">
          This page only follows a Google sign-in. If you were invited to join a team, use the link from that
          invitation to accept it. Otherwise, sign out below and create your own workspace from the sign-up page.
        </p>
        <form action={signOutForCompletionAction}>
          <Button type="submit" variant="secondary" className="w-full">
            Sign out and sign up
          </Button>
        </form>
      </AuthShell>
    );
  }

  return (
    <AuthShell cardClassName="max-w-[480px]">
      <h1 className="mb-3 text-3xl font-semibold tracking-tight text-text-primary sm:text-4xl">
        Name your workspace
      </h1>
      <p className="text-text-secondary mb-6 text-sm">
        You&apos;re signed in as <span className="text-text-primary font-medium">{user.email}</span>. Aqenra
        organizes your clients, projects, and invoices under one workspace — give yours a name to finish setting up.
      </p>
      <CompleteSignupForm next={next} />
    </AuthShell>
  );
}
