import { randomUUID } from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@/generated/prisma/client";
import { Role } from "@/generated/prisma/enums";
import CompleteGoogleSignupPage from "@/app/(auth)/signup/complete/page";
import { completeGoogleSignup, signOutForCompletionAction } from "@/app/(auth)/signup/complete/actions";
import { acceptInvitationAction } from "@/app/invite/[token]/actions";
import { seedTestData, cleanupTestData, type TestFixtures } from "../../fixtures/seed";
import { testEmail } from "../../support/run-id";
import { TEST_EMAIL_DOMAIN } from "../../support/env";
import {
  setMockAuthUser,
  getMockAuthUser,
  setMockGoogleSignupCookie,
  setMockSignOutFailure,
  setMockGetUserFailure,
  getMockSignOutCalls,
  resetAuthMock,
} from "../../support/auth-mock";
import { RedirectSignal, resetNavigationMock } from "../../support/navigation-mock";
import type { AuthActionState } from "@/types";

/**
 * Google staff sign-up completion screen
 * (src/app/(auth)/signup/complete/{page,actions}.tsx) — real Prisma
 * (PGlite-backed test database), only the Supabase Auth identity itself
 * mocked via setMockAuthUser (the same seam getOrCreateUser() already
 * reads through in every other integration test in this suite). This
 * never touches Google or Supabase's OAuth endpoints at all — it only
 * exercises what this app's own code does *after* a session already
 * exists, which is the only part of the Google flow actually implemented
 * in application code.
 */

async function renderCompletePage(next?: string): Promise<string> {
  const searchParams = Promise.resolve(next ? { next } : {});
  const element = await CompleteGoogleSignupPage({ searchParams });
  return renderToStaticMarkup(element);
}

function completeForm(organizationName: string, next = "/dashboard"): FormData {
  const formData = new FormData();
  formData.set("organizationName", organizationName);
  formData.set("next", next);
  return formData;
}

const initialState: AuthActionState = { error: null };
const createdMarkerUserIds: string[] = [];

/**
 * Mirrors exactly what markGoogleSignupPending() itself does (real
 * GoogleSignupMarker row, keyed by userId, plus the matching cookie
 * value) — this is the "legitimate, just came from Google" case. Tests
 * exercising a forged/stale/foreign marker build the mismatch directly
 * instead of calling this.
 */
async function issueValidMarker(userId: string): Promise<void> {
  const token = randomUUID();
  createdMarkerUserIds.push(userId);
  await prisma.googleSignupMarker.upsert({
    where: { userId },
    update: { token, expiresAt: new Date(Date.now() + 10 * 60 * 1000) },
    create: { userId, token, expiresAt: new Date(Date.now() + 10 * 60 * 1000) },
  });
  setMockGoogleSignupCookie(token);
}

/**
 * Real shape, confirmed empirically against this installed Prisma
 * version (7.9.1) by provisioning a disposable local database with
 * every migration applied except this feature's own, and inspecting
 * the actual thrown error — not guessed. Mirrors the established
 * pattern in test/integration/clients/delete.test.ts's own
 * realClientRestrictViolation().
 */
function missingGoogleSignupMarkerTableError(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError(
    'Invalid `prisma.googleSignupMarker.findUnique()` invocation: relation "public.GoogleSignupMarker" does not exist',
    {
      code: "P2021",
      clientVersion: "test",
      meta: {
        modelName: "GoogleSignupMarker",
        driverAdapterError: {
          cause: {
            originalCode: "42P01",
            originalMessage: 'relation "public.GoogleSignupMarker" does not exist',
            kind: "TableDoesNotExist",
            table: "public.GoogleSignupMarker",
          },
        },
      },
    },
  );
}

/** Same code (P2021), a DIFFERENT model's table missing — must never be classified as the marker's own gap. */
function missingUnrelatedTableError(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError(
    'Invalid `prisma.someOtherModel.findUnique()` invocation: relation "public.SomeOtherModel" does not exist',
    {
      code: "P2021",
      clientVersion: "test",
      meta: {
        modelName: "SomeOtherModel",
        driverAdapterError: {
          cause: {
            originalCode: "42P01",
            originalMessage: 'relation "public.SomeOtherModel" does not exist',
            kind: "TableDoesNotExist",
            table: "public.SomeOtherModel",
          },
        },
      },
    },
  );
}

/** Real shape for an unreachable database, confirmed the same way — a different code (P1001), no modelName at all. */
function connectivityFailureError(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError("Invalid invocation: can't reach database server", {
    code: "P1001",
    clientVersion: "test",
    meta: {
      driverAdapterError: {
        cause: { kind: "DatabaseNotReachable", host: "127.0.0.1", port: 55498 },
      },
    },
  });
}

describe("Google staff sign-up completion screen", () => {
  let fixtures: TestFixtures;
  const createdUserIds: string[] = [];
  const createdInvitationIds: string[] = [];

  beforeAll(async () => {
    fixtures = await seedTestData();
  });

  afterEach(() => {
    resetAuthMock();
    resetNavigationMock();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await prisma.googleSignupMarker.deleteMany({ where: { userId: { in: createdMarkerUserIds } } });
    await prisma.invitation.deleteMany({ where: { id: { in: createdInvitationIds } } });
    const memberships = await prisma.membership.findMany({
      where: { userId: { in: createdUserIds } },
      select: { organizationId: true },
    });
    const organizationIds = [...new Set(memberships.map((m) => m.organizationId))];
    await prisma.membership.deleteMany({ where: { userId: { in: createdUserIds } } });
    await prisma.subscription.deleteMany({ where: { organizationId: { in: organizationIds } } });
    await prisma.customStatusDefinition.deleteMany({ where: { organizationId: { in: organizationIds } } });
    await prisma.organization.deleteMany({ where: { id: { in: organizationIds } } });
    await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    await cleanupTestData(fixtures);
  });

  it("renders the form, showing the signed-in email, for a new identity with no workspace yet, having genuinely arrived from the Google callback", async () => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`complete-new-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockAuthUser({ id: userId, email });
    await issueValidMarker(userId);

    const markup = await renderCompletePage();

    expect(markup).toContain("Name your workspace");
    expect(markup).toContain(email);
    expect(markup).toContain("organizationName");
  });

  it("Signup-complete provenance correction — a zero-membership identity with NO marker (never came from the real Google callback) sees an explanatory message, not the form, and nothing is created", async () => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`complete-no-marker-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockAuthUser({ id: userId, email });
    // Deliberately no issueValidMarker() call and no cookie set at all —
    // this is exactly the invited-but-not-yet-accepted (or any other)
    // authenticated, zero-membership session that never actually went
    // through Google.

    const markup = await renderCompletePage();

    expect(markup).toContain("Nothing to complete here");
    expect(markup).not.toContain("organizationName");
    const memberships = await prisma.membership.findMany({ where: { userId } });
    expect(memberships).toHaveLength(0);
  });

  it("Signup-complete provenance correction — a direct POST to the action with no marker is rejected the same way, even if organizationName is supplied, and creates nothing", async () => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`complete-no-marker-action-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockAuthUser({ id: userId, email });
    // No marker set — simulates a crafted direct POST that never rendered
    // the page at all.

    const result = await completeGoogleSignup(initialState, completeForm("Should Never Exist", "/dashboard"));

    expect(result.error).toBe(
      "This page only follows a Google sign-in. If you were invited to join a team, use the link from that invitation instead.",
    );
    const memberships = await prisma.membership.findMany({ where: { userId } });
    expect(memberships).toHaveLength(0);
    const spuriousOrg = await prisma.organization.findFirst({ where: { name: "Should Never Exist" } });
    expect(spuriousOrg).toBeNull();
  });

  it("No-marker screen correction — an unauthenticated visitor to /signup/complete is redirected to /login, never shown the no-marker screen or anything else", async () => {
    setMockAuthUser(null);

    await expect(renderCompletePage()).rejects.toBeInstanceOf(RedirectSignal);
  });

  it("No-marker screen correction — reproduces the actual reported sequence: an authenticated, zero-membership, no-marker user submits the page's own action, is actually signed out, and lands on /signup with nothing created", async () => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`complete-signout-ok-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockAuthUser({ id: userId, email });
    // No marker — this is the exact session the "Nothing to complete
    // here" screen is shown to, and the exact one the old plain
    // <Link href="/signup"> would have carried, unsigned-out, straight
    // into /signup's own "if (user) redirect(/dashboard)" guard.

    let caught: unknown;
    try {
      await signOutForCompletionAction();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(RedirectSignal);
    expect((caught as RedirectSignal).url).toBe("/signup");

    // The actual effect this test exists to confirm: a REAL sign-out
    // happened (the mock identity is genuinely cleared, the same way a
    // real supabase.auth.signOut() clears the real session) — not merely
    // that some redirect occurred.
    expect(getMockAuthUser()).toBeNull();
    expect(getMockSignOutCalls()).toEqual([{ scope: "local" }]);

    // And the actual database effect the reported sequence warned about:
    // no Organization, Membership, or Subscription exists for this user.
    // (If the old <Link>-based behavior had run instead, landing
    // authenticated on /dashboard would have created exactly these.)
    const memberships = await prisma.membership.findMany({ where: { userId } });
    expect(memberships).toHaveLength(0);
    const organizations = await prisma.organization.findMany({ where: { name: { contains: email } } });
    expect(organizations).toHaveLength(0);
  });

  it("No-marker screen correction — signOut() throwing does not strand the visitor on an unsafe page: re-verified, still authenticated, sent back to /signup/complete with an honest message, nothing created", async () => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`complete-signout-throw-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockAuthUser({ id: userId, email });
    setMockSignOutFailure({ mode: "throw" });

    let caught: unknown;
    try {
      await signOutForCompletionAction();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(RedirectSignal);
    // Never /signup — this is the actual fix: the action re-verifies
    // rather than trusting that calling signOut() means it worked, and a
    // still-authenticated session is never sent to a page with a
    // "redirect if authenticated" guard that could auto-provision.
    expect((caught as RedirectSignal).url).toMatch(/^\/signup\/complete\?/);
    expect(new URL((caught as RedirectSignal).url, "http://localhost").searchParams.get("toast")).toBe(
      "We couldn't sign you out just now. Please try again.",
    );

    // Honestly reflects reality: the session was NOT cleared (the mock
    // identity is still set) — nothing here claims a sign-out that didn't
    // happen.
    expect(getMockAuthUser()).not.toBeNull();

    const memberships = await prisma.membership.findMany({ where: { userId } });
    expect(memberships).toHaveLength(0);
  });

  it("No-marker screen correction — signOut() resolving with an error (not throwing) and leaving the session intact is handled the same safe way", async () => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`complete-signout-resolve-error-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockAuthUser({ id: userId, email });
    setMockSignOutFailure({ mode: "resolve_error_no_clear" });

    let caught: unknown;
    try {
      await signOutForCompletionAction();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(RedirectSignal);
    expect((caught as RedirectSignal).url).toMatch(/^\/signup\/complete\?/);
    expect(getMockAuthUser()).not.toBeNull();

    const memberships = await prisma.membership.findMany({ where: { userId } });
    expect(memberships).toHaveLength(0);
  });

  it("Sign-out-reliability correction, follow-up — signOut() itself succeeds, but the re-check getUser() returns `user: null` with an AMBIGUOUS (non-session-missing) error: NOT treated as confirmed, sent back to /signup/complete rather than /signup", async () => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`complete-signout-ambiguous-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockAuthUser({ id: userId, email });
    // signOut() itself is left to succeed normally (no setMockSignOutFailure
    // call) — this is the actual bug this test exists to catch: the ORIGINAL
    // implementation checked only `!user` and would have treated this
    // exact shape as confirmed, purely because the re-check happened to
    // return a null user, regardless of why.
    setMockGetUserFailure({ mode: "other_error" });

    let caught: unknown;
    try {
      await signOutForCompletionAction();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(RedirectSignal);
    expect((caught as RedirectSignal).url).toMatch(/^\/signup\/complete\?/);

    const memberships = await prisma.membership.findMany({ where: { userId } });
    expect(memberships).toHaveLength(0);
  });

  it("Sign-out-reliability correction, follow-up — the specific, documented AuthSessionMissingError IS treated as confirmed, exactly like a clean null user", async () => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`complete-signout-session-missing-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockAuthUser({ id: userId, email });
    setMockGetUserFailure({ mode: "session_missing" });

    let caught: unknown;
    try {
      await signOutForCompletionAction();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(RedirectSignal);
    expect((caught as RedirectSignal).url).toBe("/signup");
  });

  it("No-marker screen correction — a pending invitation for this user's email is neither silently accepted nor discarded by any outcome of the sign-out action", async () => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`complete-signout-with-invite-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    const unrelatedOrg = await prisma.organization.create({
      data: { name: "Unrelated Invite For Signout Test", slug: `unrelated-signout-test-${randomUUID().slice(0, 8)}` },
    });
    const invitation = await prisma.invitation.create({
      data: {
        organizationId: unrelatedOrg.id,
        email,
        role: Role.MEMBER,
        token: randomUUID(),
        status: "PENDING",
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        invitedById: fixtures.owner.id,
      },
    });
    createdInvitationIds.push(invitation.id);
    setMockAuthUser({ id: userId, email });

    await expect(signOutForCompletionAction()).rejects.toBeInstanceOf(RedirectSignal);

    // Neither accepted (no membership exists) nor discarded (still
    // PENDING, still pointing at the same org) — this action has no
    // invitation-lookup-by-email logic at all, and this confirms it.
    const invitationAfter = await prisma.invitation.findUnique({ where: { id: invitation.id } });
    expect(invitationAfter?.status).toBe("PENDING");
    expect(invitationAfter?.organizationId).toBe(unrelatedOrg.id);
    const membership = await prisma.membership.findFirst({ where: { organizationId: unrelatedOrg.id, userId } });
    expect(membership).toBeNull();

    await prisma.organization.delete({ where: { id: unrelatedOrg.id } });
  });

  it("Security review — a manually supplied cookie value that does not match the stored token is rejected, even though a cookie is present", async () => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`complete-altered-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockAuthUser({ id: userId, email });
    await issueValidMarker(userId);
    // Overwrite the cookie with a value the server never issued — this is
    // exactly what `Cookie: google_signup_pending=<anything>` in a
    // manually-crafted request looks like once it reaches this app's own
    // code; the real GoogleSignupMarker row for this user still has the
    // ORIGINAL token, so this must fail even though a cookie of the right
    // NAME is present.
    setMockGoogleSignupCookie("forged-value-the-server-never-issued");

    const pageResult = await renderCompletePage();
    expect(pageResult).toContain("Nothing to complete here");

    const actionResult = await completeGoogleSignup(initialState, completeForm("Should Never Exist", "/dashboard"));
    expect(actionResult.error).toBe(
      "This page only follows a Google sign-in. If you were invited to join a team, use the link from that invitation instead.",
    );
    const memberships = await prisma.membership.findMany({ where: { userId } });
    expect(memberships).toHaveLength(0);
  });

  it("Security review — a valid marker issued for a DIFFERENT user is rejected when presented by this user, even with the same browser cookie value", async () => {
    const otherUserId = randomUUID();
    createdUserIds.push(otherUserId);
    await issueValidMarker(otherUserId);
    // The cookie above is now set to otherUserId's real, valid token.
    // Switch the mocked session to a different, unrelated user without
    // touching the cookie jar — this is exactly "user A's marker, user B's
    // session," e.g. a shared machine/browser profile, or signing out of A
    // and into B within the marker's 10-minute lifetime.
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`complete-foreign-marker-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockAuthUser({ id: userId, email });

    const pageResult = await renderCompletePage();
    expect(pageResult).toContain("Nothing to complete here");

    const actionResult = await completeGoogleSignup(initialState, completeForm("Should Never Exist", "/dashboard"));
    expect(actionResult.error).toBe(
      "This page only follows a Google sign-in. If you were invited to join a team, use the link from that invitation instead.",
    );
    const membershipsForThisUser = await prisma.membership.findMany({ where: { userId } });
    expect(membershipsForThisUser).toHaveLength(0);
    // The other user's own marker/row is untouched by this rejection.
    const otherMarker = await prisma.googleSignupMarker.findUnique({ where: { userId: otherUserId } });
    expect(otherMarker).not.toBeNull();
  });

  it("Security review — an expired marker is rejected server-side even though the cookie value matches the stored token exactly", async () => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`complete-expired-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockAuthUser({ id: userId, email });
    const token = randomUUID();
    createdMarkerUserIds.push(userId);
    // expiresAt in the past — simulates a client replaying a captured
    // cookie value well past the cookie's own Max-Age, which the server
    // never actually enforces on its own; only this stored, server-side
    // expiry does.
    await prisma.googleSignupMarker.create({
      data: { userId, token, expiresAt: new Date(Date.now() - 60 * 1000) },
    });
    setMockGoogleSignupCookie(token);

    const pageResult = await renderCompletePage();
    expect(pageResult).toContain("Nothing to complete here");

    const actionResult = await completeGoogleSignup(initialState, completeForm("Should Never Exist", "/dashboard"));
    expect(actionResult.error).toBe(
      "This page only follows a Google sign-in. If you were invited to join a team, use the link from that invitation instead.",
    );
    const memberships = await prisma.membership.findMany({ where: { userId } });
    expect(memberships).toHaveLength(0);
  });

  it("Schema-rollout gap — the completion page shows a distinct 'temporarily unavailable' state when the GoogleSignupMarker table does not exist yet, never the no-marker message and never the form", async () => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`complete-schema-gap-page-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockAuthUser({ id: userId, email });
    // A cookie must be present for hasValidGoogleSignupMarker() to reach
    // the database call at all — matches a real post-callback browser.
    setMockGoogleSignupCookie(randomUUID());
    vi.spyOn(prisma.googleSignupMarker, "findUnique").mockRejectedValueOnce(missingGoogleSignupMarkerTableError());

    const markup = await renderCompletePage();

    expect(markup).toContain("Temporarily unavailable");
    expect(markup).not.toContain("Nothing to complete here");
    expect(markup).not.toContain("organizationName");
    expect(markup).not.toContain("GoogleSignupMarker");
    expect(markup).not.toContain("P2021");
    const memberships = await prisma.membership.findMany({ where: { userId } });
    expect(memberships).toHaveLength(0);
  });

  it("Schema-rollout gap — the completion action returns the same distinct message and creates no User, Organization, Membership, or Subscription", async () => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`complete-schema-gap-action-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockAuthUser({ id: userId, email });
    setMockGoogleSignupCookie(randomUUID());
    vi.spyOn(prisma.googleSignupMarker, "findUnique").mockRejectedValueOnce(missingGoogleSignupMarkerTableError());

    const result = await completeGoogleSignup(initialState, completeForm("Should Never Exist", "/dashboard"));

    expect(result.error).toBe("We can't finish Google sign-up right now. Please try again shortly.");
    const memberships = await prisma.membership.findMany({ where: { userId } });
    expect(memberships).toHaveLength(0);
    const spuriousOrg = await prisma.organization.findFirst({ where: { name: "Should Never Exist" } });
    expect(spuriousOrg).toBeNull();
  });

  it("Schema-rollout gap — a P2021 for a DIFFERENT, unrelated table is never classified as the marker's own gap; it propagates unhandled rather than being treated as 'no marker' or valid", async () => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`complete-unrelated-p2021-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockAuthUser({ id: userId, email });
    setMockGoogleSignupCookie(randomUUID());
    vi.spyOn(prisma.googleSignupMarker, "findUnique").mockRejectedValueOnce(missingUnrelatedTableError());

    await expect(renderCompletePage()).rejects.toThrow();
    const memberships = await prisma.membership.findMany({ where: { userId } });
    expect(memberships).toHaveLength(0);
  });

  it("Schema-rollout gap — a connectivity failure (unreachable database) is never classified as the marker's own gap either; it propagates unhandled", async () => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`complete-connectivity-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockAuthUser({ id: userId, email });
    setMockGoogleSignupCookie(randomUUID());
    vi.spyOn(prisma.googleSignupMarker, "findUnique").mockRejectedValueOnce(connectivityFailureError());

    await expect(renderCompletePage()).rejects.toThrow();
    const memberships = await prisma.membership.findMany({ where: { userId } });
    expect(memberships).toHaveLength(0);
  });

  it("Schema-rollout gap — an unexpected, non-Prisma error type is never classified as the marker's own gap; it propagates unhandled", async () => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`complete-unexpected-error-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockAuthUser({ id: userId, email });
    setMockGoogleSignupCookie(randomUUID());
    vi.spyOn(prisma.googleSignupMarker, "findUnique").mockRejectedValueOnce(new TypeError("programming error, not a Prisma error at all"));

    // completeGoogleSignup has no try/catch around the marker check
    // beyond the one new, narrow case (see its own doc comment) — a
    // genuinely unexpected failure here must surface as a rejected
    // promise, never a normal {error} result that could be mistaken for
    // one of the handled cases above.
    await expect(completeGoogleSignup(initialState, completeForm("Should Never Exist", "/dashboard"))).rejects.toThrow();
    const memberships = await prisma.membership.findMany({ where: { userId } });
    expect(memberships).toHaveLength(0);
    const spuriousOrg = await prisma.organization.findFirst({ where: { name: "Should Never Exist" } });
    expect(spuriousOrg).toBeNull();
  });

  it("redirects straight to `next` instead of showing the form when an OWNER membership already exists", async () => {
    // fixtures.owner already owns fixtures.orgA.
    setMockAuthUser({ id: fixtures.owner.id, email: fixtures.owner.email });

    await expect(renderCompletePage("/dashboard")).rejects.toBeInstanceOf(RedirectSignal);
  });

  it("Google Auth Review Correction 1 — redirects straight to `next` for an existing MEMBER, never showing the form", async () => {
    // fixtures.member has a non-owner MEMBER membership in fixtures.orgA.
    setMockAuthUser({ id: fixtures.member.id, email: fixtures.member.email });

    await expect(renderCompletePage("/dashboard")).rejects.toBeInstanceOf(RedirectSignal);
  });

  it("Google Auth Review Correction 1 — redirects straight to `next` for an existing ADMIN, never showing the form", async () => {
    // fixtures.admin has a non-owner ADMIN membership in fixtures.orgA.
    setMockAuthUser({ id: fixtures.admin.id, email: fixtures.admin.email });

    await expect(renderCompletePage("/dashboard")).rejects.toBeInstanceOf(RedirectSignal);
  });

  it("Google Auth Review Correction 1 — directly submitting the completion action as an existing MEMBER never creates a second organization", async () => {
    // Exercises the mutation boundary itself (completeGoogleSignup), not
    // just the page's GET-time check — e.g. a direct POST/replay by a user
    // who already has staff membership, bypassing the page entirely.
    setMockAuthUser({ id: fixtures.member.id, email: fixtures.member.email });

    let caught: unknown;
    try {
      await completeGoogleSignup(initialState, completeForm("Should Never Exist", "/dashboard"));
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(RedirectSignal);

    const membershipsAfter = await prisma.membership.findMany({ where: { userId: fixtures.member.id } });
    expect(membershipsAfter).toHaveLength(1);
    expect(membershipsAfter[0]?.organizationId).toBe(fixtures.orgA.id);
    const spuriousOrg = await prisma.organization.findFirst({ where: { name: "Should Never Exist" } });
    expect(spuriousOrg).toBeNull();
  });

  it("Google Auth Review Correction 1 — directly submitting the completion action as an existing ADMIN never creates a second organization", async () => {
    setMockAuthUser({ id: fixtures.admin.id, email: fixtures.admin.email });

    let caught: unknown;
    try {
      await completeGoogleSignup(initialState, completeForm("Should Never Exist Either", "/dashboard"));
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(RedirectSignal);

    const membershipsAfter = await prisma.membership.findMany({ where: { userId: fixtures.admin.id } });
    expect(membershipsAfter).toHaveLength(1);
    expect(membershipsAfter[0]?.organizationId).toBe(fixtures.orgA.id);
  });

  it("creates exactly one Organization, one OWNER Membership, and a Free Subscription with the requested name", async () => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`complete-create-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockAuthUser({ id: userId, email });
    await issueValidMarker(userId);

    let caught: unknown;
    try {
      await completeGoogleSignup(initialState, completeForm("Acme Google Co.", "/dashboard"));
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(RedirectSignal);
    expect((caught as RedirectSignal).url).toMatch(/^\/dashboard\?/);

    const memberships = await prisma.membership.findMany({ where: { userId, role: Role.OWNER } });
    expect(memberships).toHaveLength(1);

    const organization = await prisma.organization.findUnique({ where: { id: memberships[0]!.organizationId } });
    expect(organization?.name).toBe("Acme Google Co.");

    const subscription = await prisma.subscription.findUnique({ where: { organizationId: organization!.id } });
    expect(subscription?.planKey).toBe("FREE");
  });

  it("Pending-invitation question (documented, not resolved by this gate) — a valid marker still lets a user with an unrelated PENDING invitation create a standalone workspace; the invitation is untouched", async () => {
    // The marker only proves "this session genuinely just completed a
    // Google callback" — it says nothing about whether an invitation
    // exists for this email, by design (see this file's own imports —
    // nothing here ever looks up Invitation by email). This test exists
    // to make that explicit and observable: a user who starts a bare
    // Google sign-in (never following their own invitation link) reaches
    // this screen exactly like a never-invited user would, and the
    // product's intended behavior for this case is not established by
    // the existing requirements — see the implementation report.
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`complete-has-pending-invite-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    const unrelatedOrg = await prisma.organization.create({
      data: { name: "Unrelated Invite Target", slug: `unrelated-invite-target-${randomUUID().slice(0, 8)}` },
    });
    const invitation = await prisma.invitation.create({
      data: {
        organizationId: unrelatedOrg.id,
        email,
        role: Role.MEMBER,
        token: randomUUID(),
        status: "PENDING",
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        invitedById: fixtures.owner.id,
      },
    });
    createdInvitationIds.push(invitation.id);

    setMockAuthUser({ id: userId, email });
    await issueValidMarker(userId);

    let caught: unknown;
    try {
      await completeGoogleSignup(initialState, completeForm("Standalone Despite Invite", "/dashboard"));
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(RedirectSignal);

    const memberships = await prisma.membership.findMany({ where: { userId, role: Role.OWNER } });
    expect(memberships).toHaveLength(1);
    const standaloneOrg = await prisma.organization.findUnique({ where: { id: memberships[0]!.organizationId } });
    expect(standaloneOrg?.name).toBe("Standalone Despite Invite");

    // The invitation is completely unaffected — still PENDING, still
    // pointing at the unrelated org, never looked up or touched.
    const invitationAfter = await prisma.invitation.findUnique({ where: { id: invitation.id } });
    expect(invitationAfter?.status).toBe("PENDING");
    const unrelatedMembership = await prisma.membership.findFirst({ where: { organizationId: unrelatedOrg.id, userId } });
    expect(unrelatedMembership).toBeNull();

    await prisma.organization.delete({ where: { id: unrelatedOrg.id } });
  });

  it("rejects a missing workspace name without creating anything", async () => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`complete-missing-name-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockAuthUser({ id: userId, email });

    const result = await completeGoogleSignup(initialState, completeForm("", "/dashboard"));
    expect(result.error).toBe("Workspace name is required.");

    const memberships = await prisma.membership.findMany({ where: { userId } });
    expect(memberships).toHaveLength(0);
  });

  it("a retried/resubmitted completion for an identity that already has a workspace never creates a second one", async () => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`complete-retry-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockAuthUser({ id: userId, email });
    // Set once, like a real shared browser cookie across every one of
    // these "tabs" — never consumed/cleared (see
    // google-signup-completion-gate.ts's own doc comment for why).
    await issueValidMarker(userId);

    const attempt = async () => {
      try {
        await completeGoogleSignup(initialState, completeForm("Retry Workspace", "/dashboard"));
      } catch (err) {
        if (!(err instanceof RedirectSignal)) throw err;
      }
    };

    await attempt();
    await attempt();
    await attempt();

    const memberships = await prisma.membership.findMany({ where: { userId, role: Role.OWNER } });
    expect(memberships).toHaveLength(1);
    const organizations = await prisma.organization.findMany({ where: { id: memberships[0]!.organizationId } });
    expect(organizations).toHaveLength(1);
  });

  it("two concurrent completion requests for the same new identity never create two workspaces", async () => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`complete-concurrent-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockAuthUser({ id: userId, email });
    // Both "tabs" share the same browser cookie jar in reality — set once.
    await issueValidMarker(userId);

    const attempt = async () => {
      try {
        await completeGoogleSignup(initialState, completeForm("Concurrent Workspace", "/dashboard"));
      } catch (err) {
        if (!(err instanceof RedirectSignal)) throw err;
      }
    };

    // Two "tabs" racing the same completion. IMPORTANT — what this actually
    // exercises: src/lib/prisma.ts configures the pg Pool with `max: 1` in
    // the PGlite test environment (PGlite's own socket server cannot serve
    // more than one connection at a time), so these two calls are queued
    // onto a single physical connection rather than genuinely racing two
    // independent Postgres transactions the way two real browser tabs
    // against a real connection pool would. This proves the application-
    // level idempotency (the any-membership check + unique-constraint +
    // P2002 retry in getOrCreateOrganizationId) gives the right result when
    // invoked twice in quick succession — it does NOT by itself prove
    // behavior under a genuine two-connection database race. The real
    // protection for that case is the pg_advisory_xact_lock added directly
    // to createPersonalOrganizationAndMembership's transaction (see
    // src/lib/current-user.ts) — not re-verified here against a true
    // multi-connection Postgres, which this test environment cannot
    // provide; see the final report for what remains unverified.
    await Promise.all([attempt(), attempt()]);

    const memberships = await prisma.membership.findMany({ where: { userId, role: Role.OWNER } });
    expect(memberships).toHaveLength(1);
  });

  it("Google Auth Review Correction 1 — a provisioning failure returns a generic, retryable message and creates nothing", async () => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`complete-failure-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    // Pre-create the User row directly (bypassing getOrCreateUser's own
    // provisionUser() path, which uses its own, unrelated $transaction call
    // for the User/SignupAttempt pair) so the single mocked rejection below
    // is consumed by exactly the transaction under test —
    // createPersonalOrganizationAndMembership's — and nothing else.
    await prisma.user.create({ data: { id: userId, email, name: "Failure Test" } });
    setMockAuthUser({ id: userId, email });
    await issueValidMarker(userId);

    // Simulated application-level rejection, no real DB interaction — the
    // same vi.spyOn(prisma, "$transaction") convention already used
    // elsewhere in this suite (see
    // test/integration/prisma-transaction-recovery.test.ts).
    vi.spyOn(prisma, "$transaction").mockRejectedValueOnce(new Error("simulated provisioning failure, no real DB involved"));

    const result = await completeGoogleSignup(initialState, completeForm("Doomed Workspace", "/dashboard"));

    expect(result.error).toBe("We couldn't set up your workspace. Please try again.");
    expect(result.error).not.toContain("simulated provisioning failure");

    const memberships = await prisma.membership.findMany({ where: { userId } });
    expect(memberships).toHaveLength(0);
    const spuriousOrg = await prisma.organization.findFirst({ where: { name: "Doomed Workspace" } });
    expect(spuriousOrg).toBeNull();
  });

  // Google Auth Review Correction 2 — sequential-ordering coverage for the
  // cross-path race between Google completion and invitation acceptance
  // identified by the independent review. Both real functions
  // (completeGoogleSignup, acceptInvitationAction) are exercised, run one
  // after the other rather than truly simultaneously — this app's shared
  // integration Prisma client is capped to a single connection
  // (src/lib/prisma.ts, PGLITE_TEST_DB: { max: 1 }), so a genuinely
  // concurrent, two-connection interleaving cannot be produced through it
  // (an attempt to force one via two independent raw connections directly
  // against the underlying PGlite instance hung rather than interleaving —
  // see the final report for that result and why it is not treated as
  // proof in either direction here). What these tests DO establish: given
  // the shared lockUserForMembershipProvisioning() both paths now
  // acquire, each of the two orderings a real interleaving could resolve
  // into produces the correct outcome — never a duplicate organization,
  // and legitimate multi-organization membership still works.
  it("Google Auth Review Correction 2 — invitation accepted first, Google completion attempted after: no personal organization is created", async () => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`race-invite-first-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    const inviteTargetOrg = await prisma.organization.create({
      data: { name: "Race Invite Target", slug: `race-invite-target-${randomUUID().slice(0, 8)}` },
    });
    const invitation = await prisma.invitation.create({
      data: {
        organizationId: inviteTargetOrg.id,
        email,
        role: Role.MEMBER,
        token: randomUUID(),
        status: "PENDING",
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        invitedById: fixtures.owner.id,
      },
    });
    createdInvitationIds.push(invitation.id);

    setMockAuthUser({ id: userId, email });

    await expect(acceptInvitationAction(invitation.token)).rejects.toBeInstanceOf(RedirectSignal);

    const membershipsAfterAccept = await prisma.membership.findMany({ where: { userId } });
    expect(membershipsAfterAccept).toHaveLength(1);
    expect(membershipsAfterAccept[0]?.organizationId).toBe(inviteTargetOrg.id);

    // The exact scenario the review flagged: Google completion attempted
    // for this same identity after the invitation has already been
    // accepted. With the shared lock, its own authoritative check (inside
    // the locked transaction) correctly sees the now-committed membership
    // and creates nothing.
    let caught: unknown;
    try {
      await completeGoogleSignup(initialState, completeForm("Should Never Exist", "/dashboard"));
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(RedirectSignal);

    const membershipsAfterGoogle = await prisma.membership.findMany({ where: { userId } });
    expect(membershipsAfterGoogle).toHaveLength(1);
    expect(membershipsAfterGoogle[0]?.organizationId).toBe(inviteTargetOrg.id);
    const spuriousOrg = await prisma.organization.findFirst({ where: { name: "Should Never Exist" } });
    expect(spuriousOrg).toBeNull();
  });

  it("Google Auth Review Correction 2 — Google completion first, then a legitimate invitation to a different organization is still accepted (multi-org membership preserved)", async () => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`race-google-first-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockAuthUser({ id: userId, email });
    await issueValidMarker(userId);

    let caught: unknown;
    try {
      await completeGoogleSignup(initialState, completeForm("Legit Personal Workspace", "/dashboard"));
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(RedirectSignal);

    const personalMembership = await prisma.membership.findFirst({ where: { userId, role: Role.OWNER } });
    expect(personalMembership).not.toBeNull();
    const personalOrgId = personalMembership!.organizationId;

    const secondOrg = await prisma.organization.create({
      data: { name: "Race Second Org", slug: `race-second-org-${randomUUID().slice(0, 8)}` },
    });
    const invitation = await prisma.invitation.create({
      data: {
        organizationId: secondOrg.id,
        email,
        role: Role.MEMBER,
        token: randomUUID(),
        status: "PENDING",
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        invitedById: fixtures.owner.id,
      },
    });
    createdInvitationIds.push(invitation.id);

    // A real, legitimate second membership for an identity that already
    // has a personal organization must still succeed — the lock serializes
    // the two writes against each other, it must never prohibit this.
    await expect(acceptInvitationAction(invitation.token)).rejects.toBeInstanceOf(RedirectSignal);

    const membershipsAfter = await prisma.membership.findMany({ where: { userId } });
    expect(membershipsAfter).toHaveLength(2);
    expect(membershipsAfter.map((m) => m.organizationId).sort()).toEqual(
      [personalOrgId, secondOrg.id].sort(),
    );
  });
});
