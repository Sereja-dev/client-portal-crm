import { notFound } from "next/navigation";
import { TEST_MODE } from "@/lib/test-mode";
import { GoogleSignInButton } from "@/components/auth/google-sign-in-button";

/**
 * Google sign-in button. TEST_MODE-only E2E verification surface, the
 * exact same pattern src/app/test-only/free-beta-banner/page.tsx and
 * src/app/test-only/theme/page.tsx already establish — needed because
 * GOOGLE_AUTH_ENABLED is not set in this repo's shared Playwright
 * webServer.env (playwright.config.ts), and test code cannot mutate the
 * already-spawned `next start` process's own env after the fact.
 *
 * Lets Playwright exercise the real GoogleSignInButton component's
 * rendering, accessible name, keyboard focus order, and responsive
 * layout deterministically, independent of whatever GOOGLE_AUTH_ENABLED
 * actually resolves to for the real /signup and /login pages. It does
 * NOT, and cannot, exercise an actual click through to Google: the real
 * signInWithOAuth()/exchangeCodeForSession() calls have no TEST_MODE stub
 * (see src/lib/supabase/server.ts's own TEST_MODE client, which
 * deliberately does not implement them) — the same honest limitation this
 * repo's E2E suite already accepts for the existing email/password
 * signup/login forms (see test/e2e/portal-signup.spec.ts's own doc
 * comment).
 *
 * Gated on the exact same flag as every other TEST_MODE surface — with
 * TEST_MODE unset, this 404s unconditionally before rendering anything,
 * so there is nothing here for a normal Production visit to ever reach.
 *
 * `force-dynamic` for the same reason every sibling TEST_MODE page needs
 * it: without it, this page is eligible for static prerendering, which
 * would bake in whatever TEST_MODE value was present at BUILD time
 * forever, ignoring the RUNTIME env the E2E webServer actually sets.
 */
export const dynamic = "force-dynamic";

export default async function GoogleSignInButtonTestOnlyPage() {
  if (!TEST_MODE) {
    notFound();
  }

  return (
    <main className="mx-auto max-w-md p-8">
      <GoogleSignInButton from="signup" redirectTo="/dashboard" />
    </main>
  );
}
