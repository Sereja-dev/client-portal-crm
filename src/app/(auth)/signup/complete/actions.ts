"use server";

import { redirect } from "next/navigation";
import { getOrCreateUser, getOrCreateOrganizationId, hasAnyStaffMembership } from "@/lib/current-user";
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

  try {
    await getOrCreateOrganizationId(user, organizationName);
  } catch {
    return { error: "We couldn't set up your workspace. Please try again." };
  }

  redirect(withToast(next, "Workspace created"));
}
