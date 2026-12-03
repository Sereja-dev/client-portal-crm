import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { getOrCreateUser, hasAnyStaffMembership } from "@/lib/current-user";
import { sanitizeRedirectPath } from "@/lib/safe-redirect";
import { resolveValidSignupInvitation } from "@/lib/invitations/resolve-signup-invitation";
import { withToast } from "@/lib/toast-url";
import { markGoogleSignupPending } from "@/lib/auth/google-signup-completion-gate";
import { attemptLocalSignOutAndVerify } from "@/lib/auth/verified-sign-out";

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
  | "invitation_mismatch"
  | "marker_write_failed";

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
    case "marker_write_failed":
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
 *
 * Every one of these three destinations (/login, /signup, and the
 * invitationToken variant of /signup) redirects an already-authenticated
 * visitor straight to /dashboard — see signOutAndRedirectWithError()'s
 * own doc comment for why that makes this function unsafe to use on its
 * own for any branch that must first sign the visitor out.
 */
function fallbackDestination(from: string, invitationToken: string | null): string {
  if (invitationToken) {
    return `/signup?invitationToken=${encodeURIComponent(invitationToken)}`;
  }
  return from === "signup" ? "/signup" : "/login";
}

/**
 * Sign-out-reliability correction — unverified_email, invitation_invalid,
 * and invitation_mismatch all used to call
 * `supabase.auth.signOut({ scope: "local" })` and then unconditionally
 * redirect to fallbackDestination()'s result. That destination is only
 * actually safe once the visitor is genuinely signed out: all three of
 * its possible targets redirect an authenticated session to /dashboard,
 * where a zero-membership identity's resolveActiveOrganizationId()
 * fallback (src/lib/current-user.ts) silently provisions a generic-named
 * workspace. signOut() is not guaranteed to succeed — see
 * attemptLocalSignOutAndVerify()'s own doc comment
 * (src/lib/auth/verified-sign-out.ts) — so this is the one place all
 * three of those branches now go through: confirmed signed out routes to
 * the normal, intended destination; anything else (an {error} result, a
 * thrown rejection, or a re-check that still finds a session) routes to
 * /auth/signed-out instead — a page with no "redirect if authenticated"
 * guard of its own, so it can never participate in this trap regardless
 * of the real session state.
 */
async function signOutAndRedirectWithError(
  supabase: SupabaseClient,
  reason: OAuthErrorReason,
  safeFallbackPath: string,
  origin: string,
): Promise<NextResponse> {
  const confirmedSignedOut = await attemptLocalSignOutAndVerify(supabase);
  const destination = confirmedSignedOut ? safeFallbackPath : "/auth/signed-out";
  return NextResponse.redirect(new URL(withToast(destination, oauthErrorMessage(reason), "error"), origin));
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
    return signOutAndRedirectWithError(
      supabase,
      "unverified_email",
      fallbackDestination(from, invitationTokenParam),
      origin,
    );
  }

  if (invitationTokenParam) {
    const invitation = await resolveValidSignupInvitation(invitationTokenParam);
    if (!invitation) {
      return signOutAndRedirectWithError(
        supabase,
        "invitation_invalid",
        fallbackDestination(from, invitationTokenParam),
        origin,
      );
    }

    // Reject an email mismatch outright — this identity is signed out and
    // never granted a Prisma User row, Organization, or Membership on the
    // strength of a Google-provided email alone. Case-insensitive exact
    // compare, matching acceptInvitationAction's own check exactly
    // (src/app/invite/[token]/actions.ts).
    if (authUser.email.trim().toLowerCase() !== invitation.email.trim().toLowerCase()) {
      return signOutAndRedirectWithError(
        supabase,
        "invitation_mismatch",
        fallbackDestination(from, invitationTokenParam),
        origin,
      );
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
  const completeResponse = NextResponse.redirect(completeUrl);
  // Signup-complete provenance correction — see
  // src/lib/auth/google-signup-completion-gate.ts's own doc comment for
  // what this does and does not protect against. user.id is the real,
  // already-verified Supabase auth user id from getOrCreateUser() above
  // — never a client-supplied value.
  //
  // Marker-write-failure correction — a thrown error from
  // markGoogleSignupPending() (e.g. a transient DB write failure) was
  // originally left completely unhandled here, surfacing as a raw,
  // unrecoverable 500 to an otherwise-successfully-authenticated visitor.
  //
  // Recovery-path correction, second pass — the first fix caught the
  // error and signed the user out before redirecting to /login or
  // /signup, reasoning that a cleared session would let those pages
  // render their form normally. Two problems with that, neither provable
  // away: (1) supabase.auth.signOut() is not guaranteed to succeed — it
  // can resolve with an {error} or reject outright, and if it does,
  // src/app/(auth)/login/page.tsx's and .../signup/page.tsx's own
  // `if (user) redirect(...)` guards still see a live session and bounce
  // straight to /dashboard, where resolveActiveOrganizationId()'s
  // zero-membership fallback (src/lib/current-user.ts) silently
  // provisions a generic-named workspace — a caught exception alone does
  // not stop this, since the redirect target's own behavior is what
  // matters, not whether this function's own try/catch ran cleanly.
  // (2) Attempting signOut() at all meant claiming (via the "local"
  // scope choice) something about session state this code could not
  // actually confirm happened.
  //
  // Fix: redirect back to /signup/complete itself — never /login or
  // /signup, and no signOut() call at all, so nothing is claimed about
  // session state that isn't true. This is safe regardless of whether
  // the session is still valid: if it is, getOrCreateUser() here finds
  // the same identity, hasAnyStaffMembership() is still false (nothing
  // was created), and the no-marker branch renders "Nothing to complete
  // here" again — the session genuinely is fine, only the marker write
  // failed, which is the honest state to show. If the session is
  // somehow already gone for an unrelated reason, this same page's own
  // getOrCreateUser() redirects to /login exactly as it already does for
  // any visit with no session — a path that was already safe before this
  // fix, unrelated to signOut. Either way, no workspace, Organization, or
  // Membership is ever created by this branch — getOrCreateOrganizationId
  // is never called from this file at all, only from the completion
  // action once the visitor explicitly names their workspace.
  //
  // A PRIOR, still-unexpired marker from an earlier successful callback
  // for this same user is untouched by this failure (the failed upsert
  // never wrote anything, and this failure response's own cookie jar is
  // never set, so the browser keeps whatever marker cookie it already
  // had) — tested directly below (see the test file's own "a prior,
  // still-valid marker" case), not assumed. This means a user who
  // completed Google once, abandoned /signup/complete, and retried
  // within the marker's 10-minute lifetime while THIS retry's own write
  // happened to fail will still see "Name your workspace" using their
  // earlier, still-genuine marker, rather than this failure's own
  // message — not a security issue (that marker still proves a real,
  // recent Google completion for this exact identity), only worth
  // documenting rather than assuming away.
  try {
    await markGoogleSignupPending(completeResponse, user.id);
  } catch {
    return NextResponse.redirect(
      new URL(
        withToast(completeUrl.pathname + completeUrl.search, oauthErrorMessage("marker_write_failed"), "error"),
        origin,
      ),
    );
  }
  return completeResponse;
}
