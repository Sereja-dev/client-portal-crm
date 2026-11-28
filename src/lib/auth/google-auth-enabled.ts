import "server-only";

/**
 * Google staff sign-in/sign-up rollout gate. "Continue with Google" is
 * rendered on /signup and /login, and the /auth/callback route itself is
 * reachable, only when this is true.
 *
 * This exists because `signInWithOAuth()` cannot detect "Google isn't
 * enabled in the Supabase project yet" before redirecting the browser
 * there — it only ever builds a URL, it never makes a network call (see
 * src/app/auth/callback/route.ts's own doc comment). Until the Google
 * provider has been configured and the exact redirect-URL allowlist
 * verified in the live Supabase project, showing the button at all would
 * risk a dead-end: a real click sending someone to a Supabase error page
 * this app has no chance to style or recover from. Default (unset) is
 * false — the button stays hidden until this is deliberately turned on
 * once that configuration is confirmed working.
 *
 * Strict parsing, matching isFreeBetaModeEnabled()'s own convention: only
 * the literal string "true" enables it.
 */
export function isGoogleAuthEnabled(): boolean {
  return process.env.GOOGLE_AUTH_ENABLED === "true";
}
