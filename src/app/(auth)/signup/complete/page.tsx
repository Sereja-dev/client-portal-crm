import { redirect } from "next/navigation";
import { getOrCreateUser, hasAnyStaffMembership } from "@/lib/current-user";
import { sanitizeRedirectPath } from "@/lib/safe-redirect";
import { parseSearchParam, type RawSearchParams } from "@/lib/list-params";
import { AuthShell } from "@/components/auth/auth-shell";
import { CompleteSignupForm } from "./complete-signup-form";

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
