"use server";

import { redirect } from "next/navigation";
import { getOrCreateUser, getOrCreateOrganizationId } from "@/lib/current-user";
import { sanitizeRedirectPath } from "@/lib/safe-redirect";
import { withToast } from "@/lib/toast-url";
import type { AuthActionState } from "@/types";

/**
 * Completes a Google-originated staff sign-up by creating the requested
 * workspace. Deliberately thin: every real guarantee here belongs to the
 * functions it calls, not to this action.
 *
 * getOrCreateUser() re-verifies the session fresh (this Server Action is
 * its own request, independent of whatever the page component already
 * checked a moment earlier) — it redirects to /login if the session is
 * gone, and to /portal if this identity is somehow a Client Portal one,
 * both unchanged, existing behaviors.
 *
 * getOrCreateOrganizationId() is the exact same idempotent,
 * transaction-guarded provisioning function every other path in this app
 * already relies on (src/lib/current-user.ts): it checks for an existing
 * OWNER membership first and returns that unchanged rather than creating
 * a second one. A refresh, a resubmit, two tabs racing, or a retry after
 * a dropped connection can therefore never create a duplicate
 * Organization for this user — the same guarantee the page's own GET-time
 * check already relies on, enforced again here at the one point that
 * actually writes.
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
  await getOrCreateOrganizationId(user, organizationName);

  redirect(withToast(next, "Workspace created"));
}
