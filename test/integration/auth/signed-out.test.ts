import { randomUUID } from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import SignedOutPage from "@/app/auth/signed-out/page";
import { retrySignOutAction } from "@/app/auth/signed-out/actions";
import { seedTestData, cleanupTestData, type TestFixtures } from "../../fixtures/seed";
import { testEmail } from "../../support/run-id";
import { TEST_EMAIL_DOMAIN } from "../../support/env";
import {
  setMockAuthUser,
  getMockAuthUser,
  setMockSignOutFailure,
  setMockGetUserFailure,
  resetAuthMock,
} from "../../support/auth-mock";
import { RedirectSignal, resetNavigationMock } from "../../support/navigation-mock";

/**
 * /auth/signed-out (src/app/auth/signed-out/{page,actions}.tsx) — the
 * safe holding page src/app/auth/callback/route.ts's
 * signOutAndRedirectWithError() lands on when it could not confirm a
 * rejected Google/invitation attempt's session was actually cleared.
 * Deliberately has no "if (user) redirect" guard of its own — these
 * tests confirm that directly, by rendering it with an authenticated
 * mock identity and checking it still renders rather than redirecting.
 */
describe("/auth/signed-out", () => {
  let fixtures: TestFixtures;
  const createdUserIds: string[] = [];

  beforeAll(async () => {
    fixtures = await seedTestData();
  });

  afterEach(() => {
    resetAuthMock();
    resetNavigationMock();
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    await cleanupTestData(fixtures);
  });

  it("renders normally for an authenticated session, never redirecting — the one property this whole page exists to guarantee", async () => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`signed-out-page-authed-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockAuthUser({ id: userId, email });

    const searchParams = Promise.resolve({ toast: "Your Google account's email isn't verified." });
    const element = await SignedOutPage({ searchParams });
    const markup = renderToStaticMarkup(element);

    expect(markup).toContain("We couldn&#x27;t finish that");
    expect(markup).toContain("Your Google account&#x27;s email isn&#x27;t verified.");
    expect(markup).toContain("Sign out and try again");
  });

  it("renders normally for an unauthenticated visitor too, with a default message when no toast is present", async () => {
    setMockAuthUser(null);

    const searchParams = Promise.resolve({});
    const element = await SignedOutPage({ searchParams });
    const markup = renderToStaticMarkup(element);

    expect(markup).toContain("Something went wrong finishing sign-in.");
  });

  it("retrySignOutAction — signOut() succeeds: confirmed cleared, redirected to /login", async () => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`signed-out-retry-ok-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockAuthUser({ id: userId, email });

    let caught: unknown;
    try {
      await retrySignOutAction();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(RedirectSignal);
    expect((caught as RedirectSignal).url).toBe("/login");
    expect(getMockAuthUser()).toBeNull();
  });

  it("retrySignOutAction — signOut() throws: re-verified, still authenticated, looped back to this same page with an escalated message rather than /login", async () => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`signed-out-retry-throw-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockAuthUser({ id: userId, email });
    setMockSignOutFailure({ mode: "throw" });

    let caught: unknown;
    try {
      await retrySignOutAction();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(RedirectSignal);
    expect((caught as RedirectSignal).url).toMatch(/^\/auth\/signed-out\?/);
    expect(getMockAuthUser()).not.toBeNull();
  });

  it("retrySignOutAction — signOut() resolves with an error, session left intact: same safe loop-back, not /login", async () => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`signed-out-retry-error-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockAuthUser({ id: userId, email });
    setMockSignOutFailure({ mode: "resolve_error_no_clear" });

    let caught: unknown;
    try {
      await retrySignOutAction();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(RedirectSignal);
    expect((caught as RedirectSignal).url).toMatch(/^\/auth\/signed-out\?/);
    expect(getMockAuthUser()).not.toBeNull();
  });

  it("retrySignOutAction — signOut() succeeds, but the re-check getUser() returns `user: null` with an AMBIGUOUS error: not treated as confirmed, loops back rather than reaching /login", async () => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`signed-out-retry-ambiguous-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockAuthUser({ id: userId, email });
    setMockGetUserFailure({ mode: "other_error" });

    let caught: unknown;
    try {
      await retrySignOutAction();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(RedirectSignal);
    expect((caught as RedirectSignal).url).toMatch(/^\/auth\/signed-out\?/);
  });

  it("retrySignOutAction for an already-unauthenticated visitor is a harmless no-op that still lands on /login", async () => {
    setMockAuthUser(null);

    let caught: unknown;
    try {
      await retrySignOutAction();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(RedirectSignal);
    expect((caught as RedirectSignal).url).toBe("/login");
  });
});
