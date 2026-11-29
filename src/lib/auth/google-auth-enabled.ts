import "server-only";

/**
 * Google staff sign-in/sign-up rollout gate. Checked in exactly two
 * places: the "Continue with Google" button's render on /signup and
 * /login (src/app/(auth)/signup/page.tsx, src/app/(auth)/login/page.tsx),
 * and — Google Auth Review Correction 2 — inside signInWithGoogle()
 * itself (src/lib/auth/google-sign-in-action.ts), since a Server Action
 * is reachable by a direct POST whether or not the page that would render
 * its button chose to. Deliberately NOT checked in
 * src/app/auth/callback/route.ts or
 * src/app/(auth)/signup/complete/{page,actions}.tsx — see
 * signInWithGoogle()'s own doc comment for exactly why gating either of
 * those by this flag's current value would risk stranding a user already
 * mid-way through a round trip that legitimately started while it was on.
 *
 * This exists because `signInWithOAuth()` cannot detect "Google isn't
 * enabled in the Supabase project yet" before redirecting the browser
 * there — it only ever builds a URL, it never makes a network call (see
 * src/app/auth/callback/route.ts's own doc comment). Until the Google
 * provider has been configured and the exact redirect-URL allowlist
 * verified in the live Supabase project, showing the button at all (or
 * letting signInWithGoogle() run) would risk a dead-end: a real click
 * sending someone to a Supabase error page this app has no chance to
 * style or recover from. Default (unset) is false — Google sign-in stays
 * unreachable until this is deliberately turned on once that
 * configuration is confirmed working. This flag only ever says "we
 * intend to offer Google here" — it can never confirm Google is actually
 * correctly configured at Supabase, and no code in this app should ever
 * treat it as if it could.
 *
 * Strict parsing, matching isFreeBetaModeEnabled()'s own convention: only
 * the literal string "true" enables it.
 */
export function isGoogleAuthEnabled(): boolean {
  return process.env.GOOGLE_AUTH_ENABLED === "true";
}
