"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { sanitizeRedirectPath } from "@/lib/safe-redirect";
import { checkRateLimit, getRequestIp, GOOGLE_OAUTH_INITIATE_LIMIT } from "@/lib/rate-limit";
import { resolveValidSignupInvitation } from "@/lib/invitations/resolve-signup-invitation";
import { isGoogleAuthEnabled } from "@/lib/auth/google-auth-enabled";
import type { AuthActionState } from "@/types";

/**
 * Same getAppBaseUrl() shape every other absolute-URL builder in this
 * codebase independently duplicates (see
 * src/lib/auth/signup-confirm-redirect.ts's own doc comment) — this is
 * that same established, deliberately-per-module convention.
 */
function getAppBaseUrl(): string {
  const explicit = process.env.APP_BASE_URL;
  if (explicit) return explicit.replace(/\/+$/, "");

  const vercelUrl = process.env.VERCEL_URL;
  if (vercelUrl) return `https://${vercelUrl}`.replace(/\/+$/, "");

  return "http://localhost:3000";
}

/**
 * Google staff sign-in/sign-up — the one Server Action both /signup's and
 * /login's "Continue with Google" button submit to (a separate <form> from
 * the existing email/password one on each page; this never touches that
 * form's own `signup`/`login` action). Reused identically by both pages —
 * OAuth doesn't distinguish "signing up" from "signing in", only
 * src/app/auth/callback/route.ts's own post-authentication check of
 * whether a Prisma User/Membership already exists does that, exactly like
 * clicking the email/password login page when no account exists yet is
 * simply an error there but would be a new identity here.
 *
 * `invitationToken`, when present (the signup page's own invitation-aware
 * form passes it, mirroring the existing hidden field in signup-form.tsx),
 * is independently re-validated here before being folded into the
 * callback URL — never trusted merely because the client claims one
 * exists, the same discipline every other invitation-token read in this
 * app already follows. It travels to /auth/callback as a query parameter
 * on *our own* redirectTo URL — Supabase preserves every query parameter
 * already present on the redirectTo it was given when it appends its own
 * `code` on a successful round trip, so this is a legitimate, intended
 * way to carry same-origin state through the provider hop, not a custom
 * or fragile mechanism.
 *
 * Invitation Context Preservation correction — a token that WAS supplied
 * but no longer re-validates (expired/revoked/accepted/invalid in the
 * moment between the page's own display-only lookup and this submission)
 * is an error, never a silent fallback into a contextless standalone
 * Google sign-up. This mirrors src/app/(auth)/signup/actions.ts's own
 * signup() — the established, authoritative rule for exactly this
 * situation on the existing email/password path (`if (invitationTokenRaw
 * && !invitation) return { error: "..." }`) — which this function had not
 * previously replicated. Without this, a person who explicitly followed a
 * staff invitation link could silently lose that context the moment their
 * invitation happened to go stale right as they clicked "Continue with
 * Google," and would be carried through to /signup/complete as if they
 * were a brand-new standalone user, with no indication anything went
 * wrong. A visitor who never had any invitation context at all (the bare
 * /signup or /login page, no token in the URL) is unaffected — this app
 * has no automatic "look up pending invitations by email" behavior
 * anywhere, for either the email/password or the Google path, and adding
 * one here would be a new product behavior, not a fix for this gap.
 *
 * Never requests any Google scope beyond the provider default (no
 * `options.scopes` is passed) — this app only needs an authenticated
 * identity, never Google Drive/Calendar/etc. access, and never persists
 * `session.provider_token`/`provider_refresh_token` anywhere.
 *
 * `queryParams: { prompt: "select_account" }` — forwarded as-is to
 * Google's own `/o/oauth2/v2/auth` endpoint (the standard, Google-
 * documented way to force its account chooser even when the browser
 * already has exactly one active Google session) via
 * signInWithOAuth()'s own passthrough mechanism. This only changes which
 * screen Google shows before the person picks an account — it has no
 * effect on Supabase's own identity/account-linking behavior, which
 * still runs entirely after Google returns a verified email, and no
 * effect on any check in src/app/auth/callback/route.ts, all of which
 * continue to key off the resulting Supabase auth user id exactly as
 * before. Without this, a returning visitor with one active Google
 * session is signed in to that account silently, with no chance to pick
 * a different one — acceptable for most logins, but worth letting the
 * person override deliberately rather than only ever offering the
 * account Google already has active.
 *
 * signInWithOAuth() itself makes no network call — it only builds a URL —
 * so a `{ error }` result here would only ever come from this app's own
 * code (an invalid provider name, a malformed redirectTo), never from
 * Supabase's own servers; whether Google is actually configured and
 * working in the live Supabase project is never something this flag, or
 * any check in this function, can determine — isGoogleAuthEnabled() below
 * only says "we intend to offer Google here," never "Google is correctly
 * set up at Supabase."
 *
 * Google Auth Review Correction 2 — isGoogleAuthEnabled() is re-checked
 * here (not only at the button's render time) because a Server Action's
 * own endpoint is reachable by a direct POST regardless of whether the
 * page that would normally render its button chose to show it — hiding
 * the button alone never stopped this function from actually running.
 * Deliberately NOT extended to src/app/auth/callback/route.ts or
 * src/app/(auth)/signup/complete/{page,actions}.tsx: gating either of
 * those by the CURRENT flag value would strand a user who legitimately
 * started this exact round trip while the flag was still on and is now
 * returning from Google's own redirect, or who already passed Google's
 * step and is mid-way through naming their workspace, the moment an
 * operator flips the flag off — through no fault of their own, with
 * nothing left to retry from. The callback is already safe to reach
 * regardless of this flag because completing it requires an unforgeable
 * upstream artifact (a real, single-use Supabase code plus the matching
 * PKCE verifier cookie) that only a round trip actually initiated through
 * this function could have produced; /signup/complete is already safe
 * regardless of this flag because any session reaching it with an
 * existing staff membership is redirected away before it can create
 * anything (see hasAnyStaffMembership in src/lib/current-user.ts).
 */
export async function signInWithGoogle(
  _prevState: AuthActionState,
  formData: FormData,
): Promise<AuthActionState> {
  if (!isGoogleAuthEnabled()) {
    return { error: "Google sign-in isn't available right now. Please use email instead." };
  }

  const ip = await getRequestIp();
  const limitCheck = checkRateLimit(GOOGLE_OAUTH_INITIATE_LIMIT, ip);
  if (limitCheck.limited) {
    return { error: limitCheck.message };
  }

  const redirectTo = sanitizeRedirectPath(String(formData.get("redirectTo") ?? ""));
  const from = String(formData.get("from") ?? "") === "signup" ? "signup" : "login";

  const invitationTokenRaw = String(formData.get("invitationToken") ?? "").trim();
  const invitation = invitationTokenRaw ? await resolveValidSignupInvitation(invitationTokenRaw) : null;

  if (invitationTokenRaw && !invitation) {
    return { error: "This invitation is no longer available. Please refresh and try again." };
  }

  const callbackParams = new URLSearchParams({ next: redirectTo, from });
  if (invitation) {
    callbackParams.set("invitationToken", invitation.token);
  }
  const callbackUrl = `${getAppBaseUrl()}/auth/callback?${callbackParams.toString()}`;

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: callbackUrl, queryParams: { prompt: "select_account" } },
  });

  if (error || !data?.url) {
    return { error: "Google sign-in isn't available right now. Please try email instead." };
  }

  redirect(data.url);
}
