"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { sanitizeRedirectPath } from "@/lib/safe-redirect";
import { checkRateLimit, getRequestIp, GOOGLE_OAUTH_INITIATE_LIMIT } from "@/lib/rate-limit";
import { resolveValidSignupInvitation } from "@/lib/invitations/resolve-signup-invitation";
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
 * Never requests any Google scope beyond the provider default (no
 * `options.scopes` is passed) — this app only needs an authenticated
 * identity, never Google Drive/Calendar/etc. access, and never persists
 * `session.provider_token`/`provider_refresh_token` anywhere.
 *
 * signInWithOAuth() itself makes no network call — it only builds a URL —
 * so a `{ error }` result here would only ever come from this app's own
 * code (an invalid provider name, a malformed redirectTo), never from
 * Supabase's own servers; "Google isn't configured in the Supabase
 * project yet" cannot be detected at this point at all (see
 * src/lib/auth/google-auth-enabled.ts's own doc comment on why the button
 * itself stays gated instead).
 */
export async function signInWithGoogle(
  _prevState: AuthActionState,
  formData: FormData,
): Promise<AuthActionState> {
  const ip = await getRequestIp();
  const limitCheck = checkRateLimit(GOOGLE_OAUTH_INITIATE_LIMIT, ip);
  if (limitCheck.limited) {
    return { error: limitCheck.message };
  }

  const redirectTo = sanitizeRedirectPath(String(formData.get("redirectTo") ?? ""));
  const from = String(formData.get("from") ?? "") === "signup" ? "signup" : "login";

  const invitationTokenRaw = String(formData.get("invitationToken") ?? "").trim();
  const invitation = invitationTokenRaw ? await resolveValidSignupInvitation(invitationTokenRaw) : null;

  const callbackParams = new URLSearchParams({ next: redirectTo, from });
  if (invitation) {
    callbackParams.set("invitationToken", invitation.token);
  }
  const callbackUrl = `${getAppBaseUrl()}/auth/callback?${callbackParams.toString()}`;

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: callbackUrl },
  });

  if (error || !data?.url) {
    return { error: "Google sign-in isn't available right now. Please try email instead." };
  }

  redirect(data.url);
}
