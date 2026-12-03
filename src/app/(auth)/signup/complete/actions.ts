"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrCreateUser, getOrCreateOrganizationId, hasAnyStaffMembership } from "@/lib/current-user";
import { hasValidGoogleSignupMarker, GoogleSignupMarkerSchemaUnavailableError } from "@/lib/auth/google-signup-completion-gate";
import { attemptLocalSignOutAndVerify } from "@/lib/auth/verified-sign-out";
import { sanitizeRedirectPath } from "@/lib/safe-redirect";
import { withToast } from "@/lib/toast-url";
import type { AuthActionState } from "@/types";

/**
 * Completes a Google-originated staff sign-up by creating the requested
 * workspace.
 *
 * getOrCreateUser() re-verifies the session fresh (this Server Action is
 * its own request, independent of whatever the page component already
 * checked a moment earlier) — it redirects to /login if the session is
 * gone, and to /portal if this identity is somehow a Client Portal one,
 * both unchanged, existing behaviors.
 *
 * Google Auth Review Correction 1 — the GET-time page check is not the
 * authoritative one: a membership can appear between that render and this
 * submission (an invitation accepted in another tab, a direct resubmission
 * of this form by a user who was already staff). This action re-runs the
 * exact same any-role membership check immediately before ever calling
 * getOrCreateOrganizationId(), right at the point that actually writes, and
 * never proceeds to create a workspace if it now finds one.
 *
 * getOrCreateOrganizationId() is the same idempotent, transaction-guarded
 * provisioning function every other path in this app already relies on
 * (src/lib/current-user.ts), now also holding a per-user Postgres advisory
 * lock for the duration of its own transaction — see
 * createPersonalOrganizationAndMembership's doc comment there for exactly
 * what that does and does not prove. A refresh, a resubmit, or a retry
 * after a dropped connection all land on the same already-created
 * Organization rather than a second one. A genuine failure inside that
 * call (e.g. the bounded FK-race recovery itself failing) is caught here
 * and turned into a retryable, generic message — never a raw database or
 * provider error, and never left to escape as an unhandled exception.
 *
 * Signup-complete provenance correction — hasValidGoogleSignupMarker() is
 * re-checked here, not only in page.tsx's own GET-time render (see
 * google-signup-completion-gate.ts's own doc comment): a direct POST to
 * this Server Action, bypassing the page entirely, must be rejected
 * exactly the same way the page's own render would have been — the page
 * check alone would never stop a crafted request that skips rendering
 * altogether. Passed user.id — the real, freshly-verified id from
 * getOrCreateUser() above, never anything read from the request — so the
 * lookup is bound to who this session actually, verifiably is.
 */
export async function completeGoogleSignup(
  _prevState: AuthActionState,
  formData: FormData,
): Promise<AuthActionState> {
  const next = sanitizeRedirectPath(String(formData.get("next") ?? ""));
  const organizationName = String(formData.get("organizationName") ?? "").trim();

  if (!organizationName) {
    return { error: "Workspace name is required." };
  }

  const user = await getOrCreateUser();

  if (await hasAnyStaffMembership(user.id)) {
    redirect(withToast(next, "Signed in with Google"));
  }

  let hasMarker: boolean;
  try {
    hasMarker = await hasValidGoogleSignupMarker(user.id);
  } catch (err) {
    if (!(err instanceof GoogleSignupMarkerSchemaUnavailableError)) {
      throw err;
    }
    // Same schema-rollout gap as page.tsx's own catch — an honest,
    // generic message, never the eligibility-sounding no-marker one,
    // and never a workspace.
    return { error: "We can't finish Google sign-up right now. Please try again shortly." };
  }

  if (!hasMarker) {
    return {
      error:
        "This page only follows a Google sign-in. If you were invited to join a team, use the link from that invitation instead.",
    };
  }

  try {
    await getOrCreateOrganizationId(user, organizationName);
  } catch {
    return { error: "We couldn't set up your workspace. Please try again." };
  }

  redirect(withToast(next, "Workspace created"));
}

/**
 * No-marker screen correction — the "Nothing to complete here" branch of
 * ./page.tsx previously linked straight to `/signup` with a plain
 * `<Link>`. For the exact session that branch is shown to (authenticated,
 * zero-membership, no valid Google marker — most plausibly an invited
 * staff member who hasn't accepted their invitation yet), that link was
 * not what it looked like: `/signup`'s own page-level guard
 * (`if (user) redirect(redirectTo)`) fires for any authenticated session
 * regardless of membership, sending them to /dashboard instead — where
 * resolveActiveOrganizationId()'s zero-membership fallback
 * (src/lib/current-user.ts) silently provisions a generic-named personal
 * workspace. One click on a link that looked like "go sign up" would
 * instead have given them an unwanted workspace with no form, no name
 * prompt, and no indication anything was created.
 *
 * Fix, mirroring the existing, identical-shaped problem
 * src/app/invite/[token]/actions.ts's own signOutForInviteAction already
 * solves ("you're authenticated as someone for whom this screen doesn't
 * apply; let them deliberately switch"): a real, explicit, local-scope
 * sign-out the visitor themselves triggers by submitting a form whose
 * button says exactly what it does — never a silent side effect of
 * viewing the page or of some other action. Does not touch invitations,
 * memberships, or Organizations in any way — the only intended effect is
 * ending the current session.
 *
 * Sign-out-reliability correction — signOut() is not guaranteed to
 * succeed: it can resolve with an {error} or throw without actually
 * clearing the session. Redirecting straight to /signup on the strength
 * of having CALLED signOut, without checking, would let a still-
 * authenticated, zero-membership session hit /signup's own
 * `if (user) redirect(...)` guard and land on /dashboard exactly as
 * described above — the one thing this whole action exists to prevent.
 * attemptLocalSignOutAndVerify() (src/lib/auth/verified-sign-out.ts) is
 * what actually establishes whether the session is gone, rather than
 * assuming it from having attempted signOut; only then is /signup safe
 * to reach. If it's still there (or couldn't be confirmed), the visitor
 * is sent back to this same screen with an honest message — never
 * silently told they were signed out when that wasn't confirmed, and
 * never sent anywhere that could auto-provision a workspace.
 */
export async function signOutForCompletionAction(): Promise<void> {
  const supabase = await createClient();
  const confirmedSignedOut = await attemptLocalSignOutAndVerify(supabase);

  if (!confirmedSignedOut) {
    redirect(withToast("/signup/complete", "We couldn't sign you out just now. Please try again.", "error"));
  }

  redirect("/signup");
}
