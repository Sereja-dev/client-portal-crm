import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getOrCreateUser, hasAnyStaffMembership } from "@/lib/current-user";
import { sanitizeRedirectPath } from "@/lib/safe-redirect";
import { resolveValidSignupInvitation } from "@/lib/invitations/resolve-signup-invitation";
import { withToast } from "@/lib/toast-url";

/**
 * Google OAuth callback — the one app-side endpoint Supabase redirects
 * back to once a Google sign-in completes, fails, or is cancelled at
 * Supabase's own /auth/v1/authorize endpoint. This is NOT the URL
 * registered in Google Cloud Console (that is Supabase's own
 * https://<project-ref>.supabase.co/auth/v1/callback) — this route is
 * only ever reached via the `redirectTo` this app itself passed to
 * supabase.auth.signInWithOAuth() (see
 * src/lib/auth/google-sign-in-action.ts), with a `code` (PKCE auth code)
 * query parameter appended by Supabase on success, or `error`/
 * `error_description` on failure/cancellation.
 *
 * `@supabase/ssr` forces PKCE for this client (confirmed directly against
 * the installed package: createServerClient hardcodes `flowType: "pkce"`,
 * placed after any caller-supplied value so it can't be overridden) — the
 * PKCE code_verifier cookie set when signInWithOAuth() was called is read
 * back transparently by exchangeCodeForSession() below, through the exact
 * same cookie adapter (src/lib/supabase/server.ts) every other Supabase
 * call in this app already uses. Nothing here handles the verifier
 * manually.
 *
 * `next`, `from`, and `invitationToken` are the three query parameters
 * this app itself placed on its own `redirectTo` before the provider hop
 * (see google-sign-in-action.ts) — Supabase preserves them as-is and
 * appends `code` alongside. `next` is re-sanitized here regardless of
 * having already been sanitized once before being sent — the same
 * "never trust a value twice for the same reason" discipline
 * src/app/auth/confirm/route.ts's own doc comment already documents for
 * its own `next` parameter. `invitationToken`, if present, is re-resolved
 * here from scratch — never trusted merely because it appears on this
 * URL.
 */

type OAuthErrorReason =
  | "cancelled"
  | "missing_code"
  | "exchange_failed"
  | "unverified_email"
  | "invitation_invalid"
  | "invitation_mismatch";

/** Generic, safe messages only — never a raw Supabase/AuthError message, status, or code. */
function oauthErrorMessage(reason: OAuthErrorReason): string {
  switch (reason) {
    case "cancelled":
      return "Google sign-in was cancelled.";
    case "unverified_email":
      return "Your Google account's email isn't verified. Verify it with Google, then try again, or sign up with email instead.";
    case "invitation_invalid":
      return "This invitation is no longer available. Please refresh and try again.";
    case "invitation_mismatch":
      return "That Google account's email doesn't match the invitation. Sign in with the invited email instead.";
    case "missing_code":
    case "exchange_failed":
    default:
      return "Google sign-in didn't complete. Please try again.";
  }
}

/**
 * Picks the one page a failure should send the visitor back to. An
 * invitation-originated attempt always goes back to the invitation-aware
 * signup form (re-showing the same "You're joining <org>" context) rather
 * than a bare /login, so a mismatched-email rejection doesn't strand them
 * on a page with no way to retry with the right account's context intact.
 */
function fallbackDestination(from: string, invitationToken: string | null): string {
  if (invitationToken) {
    return `/signup?invitationToken=${encodeURIComponent(invitationToken)}`;
  }
  return from === "signup" ? "/signup" : "/login";
}

export async function GET(request: Request): Promise<NextResponse> {
  const url = new URL(request.url);
  const origin = url.origin;

  const next = sanitizeRedirectPath(url.searchParams.get("next"), "/dashboard");
  const from = url.searchParams.get("from") === "signup" ? "signup" : "login";
  const invitationTokenParam = url.searchParams.get("invitationToken");

  const providerError = url.searchParams.get("error");
  const code = url.searchParams.get("code");

  function redirectWithError(reason: OAuthErrorReason): NextResponse {
    const destination = fallbackDestination(from, invitationTokenParam);
    return NextResponse.redirect(new URL(withToast(destination, oauthErrorMessage(reason), "error"), origin));
  }

  // Google's own cancel response (and any other provider-side rejection)
  // reaches us as `?error=...` before Supabase ever issues a `code` — this
  // is reached before any Supabase Auth call, so nothing has been created
  // or signed in yet.
  if (providerError) {
    return redirectWithError("cancelled");
  }

  if (!code) {
    return redirectWithError("missing_code");
  }

  const supabase = await createClient();
  const { data, error } = await supabase.auth.exchangeCodeForSession(code);

  if (error || !data.session || !data.user) {
    return redirectWithError("exchange_failed");
  }

  const authUser = data.user;

  // Google-verified accounts normally arrive with this already set, but it
  // is never assumed — an identity Supabase itself doesn't consider to
  // have a verified email is rejected rather than silently provisioned.
  if (!authUser.email || !authUser.email_confirmed_at) {
    await supabase.auth.signOut({ scope: "local" });
    return redirectWithError("unverified_email");
  }

  if (invitationTokenParam) {
    const invitation = await resolveValidSignupInvitation(invitationTokenParam);
    if (!invitation) {
      await supabase.auth.signOut({ scope: "local" });
      return redirectWithError("invitation_invalid");
    }

    // Reject an email mismatch outright — this identity is signed out and
    // never granted a Prisma User row, Organization, or Membership on the
    // strength of a Google-provided email alone. Case-insensitive exact
    // compare, matching acceptInvitationAction's own check exactly
    // (src/app/invite/[token]/actions.ts).
    if (authUser.email.trim().toLowerCase() !== invitation.email.trim().toLowerCase()) {
      await supabase.auth.signOut({ scope: "local" });
      return redirectWithError("invitation_mismatch");
    }

    // Email matches: establish the Prisma User row only — never an
    // Organization or Membership. acceptInvitationAction remains the sole
    // authority for granting membership, exactly like the existing
    // email/password invited-signup branch in
    // src/app/(auth)/signup/actions.ts.
    await getOrCreateUser();
    return NextResponse.redirect(
      new URL(withToast(`/invite/${invitation.token}`, "Signed in with Google"), origin),
    );
  }

  // Not an invitation. getOrCreateUser() both creates the Prisma User row
  // if this is a brand-new identity and — unchanged, existing behavior —
  // redirects to /portal instead if this exact Supabase Auth id already
  // belongs to a Client Portal identity, so a portal-only identity can
  // never silently end up with a staff User row or workspace just because
  // it reached this staff-only route.
  const user = await getOrCreateUser();

  // Google Auth Review Correction 1 — checks for ANY existing Membership
  // (OWNER, ADMIN, or MEMBER — see hasAnyStaffMembership's own doc
  // comment), not only OWNER. An existing non-owner staff member must
  // never be treated as a brand-new standalone user merely because they
  // lack an OWNER membership; routing them to `next` here lets the
  // application's own established organization-resolution and
  // suspended-membership handling (resolveActiveOrganizationId, via
  // whatever page `next` lands on) take over exactly as it already does
  // for every other entry point.
  if (await hasAnyStaffMembership(user.id)) {
    // A recognized existing staff user — reaches their existing
    // workspace, never prompted to create another one.
    return NextResponse.redirect(new URL(withToast(next, "Signed in with Google"), origin));
  }

  // A genuinely new standalone Google identity (or one that started this
  // completion before and never finished — /signup/complete's own GET
  // re-checks the same any-role membership condition and skips straight
  // to `next` if one already exists by the time it loads, so this is
  // safe to reach on a retry too). The workspace itself is created only
  // once the visitor explicitly names it there — never here.
  const completeUrl = new URL("/signup/complete", origin);
  if (next !== "/dashboard") {
    completeUrl.searchParams.set("next", next);
  }
  return NextResponse.redirect(completeUrl);
}
