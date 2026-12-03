import { randomBytes } from "node:crypto";
import type { BrowserContext } from "@playwright/test";
import { dbQuery } from "./e2e-db-client";

// Mirrors src/lib/test-mode.ts exactly (can't import it directly — that
// file is server-only Next.js code, not meant to run inside Playwright's
// own Node process). Keeping the cookie name/encoding in sync is enforced
// by scripts/security-checks/check-no-test-mode.mjs's "shared gate"
// check on the app side, and by test/integration having already exercised
// decodeTestModeIdentity()'s exact inverse of this encoding.
const TEST_USER_COOKIE = "x_e2e_test_user";

// Mirrors src/lib/auth/google-signup-completion-gate.ts exactly (same
// constraint as TEST_USER_COOKIE above — that file is server-only and
// can't be imported here). hasValidGoogleSignupMarker() looks up a real
// GoogleSignupMarker row by the verified userId and compares its stored
// token against the cookie value, so injecting only a cookie (the way
// injectTestSession injects the identity) is rejected exactly like a
// forged one — both the row and the matching cookie are required.
const MARKER_COOKIE = "google_signup_pending";
const MARKER_COOKIE_PATH = "/signup/complete";
const MARKER_LIFETIME_MS = 10 * 60 * 1000;

export type E2EIdentity = { id: string; email: string };

function encode(identity: E2EIdentity): string {
  return Buffer.from(JSON.stringify(identity), "utf8").toString("base64url");
}

/**
 * Injects a test identity directly into the browser context — the E2E
 * equivalent of Stage 4's auth-mock harness, necessary because this
 * sandbox has no real Supabase Auth to sign in against (see the Stage 5
 * report). Every other authorization boundary (Prisma queries scoped by
 * organizationId/clientId, role checks, ...) still runs for real; only
 * identity resolution is short-circuited, and only when the app itself
 * was started with TEST_MODE=1 (see playwright.config.ts's webServer).
 */
export async function injectTestSession(context: BrowserContext, identity: E2EIdentity, baseURL: string): Promise<void> {
  const url = new URL(baseURL);
  await context.addCookies([
    {
      name: TEST_USER_COOKIE,
      value: encode(identity),
      domain: url.hostname,
      path: "/",
      httpOnly: true,
      secure: url.protocol === "https:",
      sameSite: "Lax",
    },
  ]);
}

/**
 * Establishes a real, server-verifiable Google-signup marker for
 * `identity` — the GoogleSignupMarker row hasValidGoogleSignupMarker()
 * looks up by userId, plus the matching cookie, generated fresh per call
 * (never a reused or hardcoded value). Required for any E2E test that
 * expects /signup/complete to show the completion form: that gate exists
 * precisely because an authenticated, zero-membership session alone is no
 * longer sufficient (see google-signup-completion-gate.ts), so
 * injectTestSession() alone — correct for every other spec — no longer
 * suffices here.
 *
 * Call this after injectTestSession() for the same identity, once per
 * test. Each test uses its own fresh randomUUID() identity (see
 * newIdentity() in the spec), so concurrent desktop/mobile runs and
 * retries each get their own row and never overwrite one another; the
 * row is upserted (mirroring markGoogleSignupPending() itself), so a
 * retry of the same test is also safe. Cleaned up by the caller alongside
 * the rest of that identity's fixtures (see cleanupIdentity() in the
 * spec) — this function only creates.
 */
export async function injectGoogleSignupMarker(context: BrowserContext, identity: E2EIdentity, baseURL: string): Promise<void> {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + MARKER_LIFETIME_MS);

  await dbQuery("googleSignupMarker", "upsert", {
    where: { userId: identity.id },
    update: { token, expiresAt },
    create: { userId: identity.id, token, expiresAt },
  });

  const url = new URL(baseURL);
  await context.addCookies([
    {
      name: MARKER_COOKIE,
      value: token,
      domain: url.hostname,
      path: MARKER_COOKIE_PATH,
      httpOnly: true,
      secure: url.protocol === "https:",
      sameSite: "Lax",
    },
  ]);
}
