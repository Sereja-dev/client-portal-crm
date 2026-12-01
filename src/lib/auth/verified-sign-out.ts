import "server-only";
import { isAuthSessionMissingError, type SupabaseClient } from "@supabase/supabase-js";

/**
 * Sign-out-reliability correction — a review found several Google
 * auth/invitation rejection branches calling `supabase.auth.signOut()`
 * and then unconditionally redirecting to a destination that assumes the
 * session is now gone (`/login`, `/signup`, or one with an
 * `?invitationToken=...` query), all of which redirect an already-
 * authenticated visitor straight to `/dashboard` — where a zero-
 * membership identity's `resolveActiveOrganizationId()` fallback
 * (src/lib/current-user.ts) silently provisions a generic-named
 * workspace. `signOut()` is not guaranteed to succeed: it can resolve
 * with an `{ error }` or reject outright, without actually clearing the
 * session, and a caught exception alone proves nothing about that — only
 * the redirect target's own behavior matters, not whether this code's
 * own try/catch ran cleanly.
 *
 * This function is the one place that answers the only question that
 * actually matters: is the visitor confirmed signed out now, or not?
 * Never assumed from having merely called signOut() — established by
 * re-checking getUser() afterward. Used by every rejection branch in
 * src/app/auth/callback/route.ts, by
 * src/app/(auth)/signup/complete/actions.ts's signOutForCompletionAction,
 * and by src/app/auth/signed-out/actions.ts's retry action — each of
 * those callers decides what "not confirmed" means for its own
 * situation (most land on a page with no "redirect if authenticated"
 * guard of its own, rather than trusting a destination that has one).
 *
 * Correction — `{ data: { user: null } }` alone is not sufficient
 * evidence. Read directly from the installed @supabase/auth-js source
 * (node_modules/@supabase/auth-js/dist/module/GoTrueClient.js, `_getUser`):
 * its own catch block returns `{ data: { user: null }, error }` for
 * EVERY `AuthError` the underlying request can produce — not only the
 * one that actually means "no session." It calls
 * `isAuthSessionMissingError(error)` internally to decide whether to
 * also clear its own local session state; this function uses the same,
 * real, exported check (re-exported from @supabase/supabase-js, which
 * re-exports all of @supabase/auth-js) to tell that specific, expected
 * "genuinely signed out" error apart from any other AuthError (a
 * network failure, a server error, a malformed token) that can equally
 * produce `user: null` without the session actually being gone. Only
 * `user: null` with no error, or `user: null` with specifically
 * AuthSessionMissingError, counts as confirmed — any other error
 * accompanying a null user is treated the same as a found user: not
 * confirmed, fail closed.
 *
 * What this function's own re-check, within one request, actually
 * verifies: @supabase/auth-js's `__loadSession()` (same file) reads the
 * session fresh from `this.storage` on every call — never a cached,
 * potentially-stale in-memory copy — and that storage is backed by the
 * exact same next/headers `cookies()` object src/lib/supabase/server.ts
 * hands it. Confirmed directly, not assumed, that a mutation made via
 * that same `cookies()` API inside a Route Handler reaches the browser
 * even when a separately-constructed NextResponse is what's ultimately
 * returned (verified with a real HTTP request against this app's own
 * dev server — see the implementation report for the exact result).
 * What remains genuinely unverifiable from the server alone: whether a
 * real browser, under real network conditions, actually receives and
 * applies that Set-Cookie header every time.
 */
export async function attemptLocalSignOutAndVerify(supabase: SupabaseClient): Promise<boolean> {
  try {
    await supabase.auth.signOut({ scope: "local" });
  } catch {
    // Re-verified below regardless of whether this specific call threw.
  }

  try {
    const { data, error } = await supabase.auth.getUser();
    if (data.user) return false;
    return error === null || isAuthSessionMissingError(error);
  } catch {
    // The re-check itself failing is not evidence the session is gone —
    // fail closed (treat as "not confirmed signed out"), the same
    // conservative default every caller already applies to a found
    // user. Every other getUser() call in this codebase (e.g.
    // getVerifiedAuthUser()) is left unwrapped, a pre-existing,
    // codebase-wide assumption this one function alone cannot fix —
    // this catch exists only because THIS function's specific job is to
    // answer "is sign-out confirmed," and an exception here is itself an
    // unconfirmed answer, not a true one.
    return false;
  }
}
