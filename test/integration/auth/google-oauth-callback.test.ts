import { randomUUID } from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@/generated/prisma/client";
import { Role } from "@/generated/prisma/enums";
import { GET as callbackGet } from "@/app/auth/callback/route";
import CompleteGoogleSignupPage from "@/app/(auth)/signup/complete/page";
import { seedTestData, cleanupTestData, type TestFixtures } from "../../fixtures/seed";
import { testEmail } from "../../support/run-id";
import { TEST_EMAIL_DOMAIN } from "../../support/env";
import {
  setMockExchangeCodeConfig,
  getMockSignOutCalls,
  setMockSignOutFailure,
  setMockGetUserFailure,
  setMockGoogleSignupCookie,
  resetAuthMock,
} from "../../support/auth-mock";
import { RedirectSignal, resetNavigationMock } from "../../support/navigation-mock";

/** Reads a one-shot toast query param off a redirect Location header, decoded (never a literal string/encoding comparison — withToast() uses URLSearchParams, whose encoding differs from encodeURIComponent). */
function toastMessageFrom(location: string): string | null {
  return new URL(location).searchParams.get("toast");
}

/**
 * Real shape, confirmed empirically against this installed Prisma
 * version (7.9.1) by provisioning a disposable local database with
 * every migration applied except this feature's own, and inspecting the
 * actual thrown error from `prisma.googleSignupMarker.upsert()` against
 * it — not guessed. Mirrors the equivalent helper in
 * google-signup-complete.test.ts.
 */
function missingGoogleSignupMarkerTableError(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError(
    'Invalid `prisma.googleSignupMarker.upsert()` invocation: relation "public.GoogleSignupMarker" does not exist',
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

/**
 * Google OAuth callback (src/app/auth/callback/route.ts) — real Route
 * Handler, real Prisma (PGlite-backed test database), with only
 * supabase.auth.exchangeCodeForSession() mocked via the shared
 * test/integration/setup-mocks.ts seam (setMockExchangeCodeConfig). This
 * is a MOCKED-OAUTH test, not a real Google sign-in — nothing here talks
 * to Google or Supabase's real /authorize endpoint; see the implementation
 * report's own "mocked vs real-provider" distinction.
 */

function callbackRequest(params: Record<string, string>): Request {
  const url = new URL("http://localhost/auth/callback");
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  return new Request(url);
}

async function createInvitation(
  fixtures: TestFixtures,
  overrides: Partial<{ email: string; status: "PENDING" | "ACCEPTED" | "REVOKED"; expiresAt: Date }> = {},
) {
  const email =
    overrides.email ?? testEmail(`google-invite-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
  return prisma.invitation.create({
    data: {
      organizationId: fixtures.orgA.id,
      email,
      role: Role.MEMBER,
      token: randomUUID(),
      status: overrides.status ?? "PENDING",
      expiresAt: overrides.expiresAt ?? new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      invitedById: fixtures.owner.id,
    },
  });
}

describe("GET /auth/callback — Google OAuth (mocked exchangeCodeForSession, real Prisma)", () => {
  let fixtures: TestFixtures;
  const createdUserIds: string[] = [];
  const createdPortalUserIds: string[] = [];
  const createdInvitationIds: string[] = [];
  const createdOrgIds: string[] = [];

  beforeAll(async () => {
    fixtures = await seedTestData();
  });

  afterEach(() => {
    resetAuthMock();
    resetNavigationMock();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await prisma.googleSignupMarker.deleteMany({ where: { userId: { in: createdUserIds } } });
    await prisma.membership.deleteMany({ where: { userId: { in: createdUserIds } } });
    await prisma.membership.deleteMany({ where: { organizationId: { in: createdOrgIds } } });
    await prisma.invitation.deleteMany({ where: { id: { in: createdInvitationIds } } });
    await prisma.portalUser.deleteMany({ where: { id: { in: createdPortalUserIds } } });
    await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    await prisma.organization.deleteMany({ where: { id: { in: createdOrgIds } } });
    await cleanupTestData(fixtures);
  });

  it("a genuinely new standalone identity: creates the User row, no Organization/Membership, and sends them to /signup/complete", async () => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`google-new-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockExchangeCodeConfig({ kind: "success", user: { id: userId, email, email_confirmed_at: new Date().toISOString() } });

    const response = await callbackGet(callbackRequest({ code: "auth-code", next: "/dashboard", from: "signup" }));

    expect(response.headers.get("location")).toBe("http://localhost/signup/complete");
    // Signup-complete provenance correction — only a genuine redirect to
    // /signup/complete sets this marker; see
    // google-signup-completion-gate.ts's own doc comment for what it does
    // and does not protect against.
    expect(response.headers.get("set-cookie")).toContain("google_signup_pending=");

    const user = await prisma.user.findUnique({ where: { id: userId } });
    expect(user?.email).toBe(email);
    const memberships = await prisma.membership.findMany({ where: { userId } });
    expect(memberships).toHaveLength(0);
  });

  it("Marker-write-failure correction, second pass — a thrown error from the marker write is caught, the redirect lands back on /signup/complete (never /login or /signup), and no signOut() is attempted or claimed", async () => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`google-marker-write-fail-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockExchangeCodeConfig({ kind: "success", user: { id: userId, email, email_confirmed_at: new Date().toISOString() } });

    // Simulated application-level rejection, no real DB interaction — same
    // convention as test/integration/prisma-transaction-recovery.test.ts
    // and the completion action's own equivalent failure test.
    vi.spyOn(prisma.googleSignupMarker, "upsert").mockRejectedValueOnce(
      new Error("simulated marker write failure, no real DB involved"),
    );

    const response = await callbackGet(callbackRequest({ code: "auth-code", next: "/dashboard", from: "login" }));

    expect(response.status).toBeGreaterThanOrEqual(300);
    expect(response.status).toBeLessThan(400);
    const location = response.headers.get("location") ?? "";
    // Not /login, not /signup — this is the actual fix: neither of those
    // pages is safe to send a possibly-still-authenticated session to.
    expect(location).toMatch(/^http:\/\/localhost\/signup\/complete\?/);
    expect(toastMessageFrom(location)).toBe("Google sign-in didn't complete. Please try again.");

    // The second-pass fix: no signOut() call at all for this failure, so
    // nothing is claimed about session state that was never confirmed.
    expect(getMockSignOutCalls()).toHaveLength(0);

    // No GoogleSignupMarker row, Organization, or Membership exists —
    // the failed write created nothing, and nothing downstream ran.
    const marker = await prisma.googleSignupMarker.findUnique({ where: { userId } });
    expect(marker).toBeNull();
    const memberships = await prisma.membership.findMany({ where: { userId } });
    expect(memberships).toHaveLength(0);
  });

  it("Marker-write-failure correction, second pass — the actual recovery path: rendering /signup/complete again (session still intact, since nothing signed it out) shows the no-marker screen, not an auto-provisioned workspace", async () => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`google-marker-write-fail-recovery-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockExchangeCodeConfig({ kind: "success", user: { id: userId, email, email_confirmed_at: new Date().toISOString() } });
    vi.spyOn(prisma.googleSignupMarker, "upsert").mockRejectedValueOnce(
      new Error("simulated marker write failure, no real DB involved"),
    );

    const response = await callbackGet(callbackRequest({ code: "auth-code", next: "/dashboard", from: "login" }));
    expect(response.headers.get("location")).toMatch(/^http:\/\/localhost\/signup\/complete\?/);

    // The mock identity was never cleared (confirmed above: zero signOut
    // calls) — rendering the real, unmodified /signup/complete page here,
    // for the SAME still-"authenticated" mock identity, is what proves
    // the actual recovery path, not only the callback's own redirect
    // response. getOrCreateUser() inside the page re-resolves the same
    // user; hasAnyStaffMembership() is still false (nothing was created);
    // the no-marker branch renders normally rather than throwing or
    // redirecting anywhere that could auto-provision.
    const searchParams = Promise.resolve({});
    const element = await CompleteGoogleSignupPage({ searchParams });
    const markup = renderToStaticMarkup(element);

    expect(markup).toContain("Nothing to complete here");
    expect(markup).toContain("Sign out and sign up");
    expect(markup).not.toContain("organizationName");

    // And the failure mode this guards against, confirmed absent: no
    // Organization/Membership was silently created for this identity by
    // way of landing on /dashboard instead.
    const memberships = await prisma.membership.findMany({ where: { userId } });
    expect(memberships).toHaveLength(0);
  });

  it("Marker-write-failure correction — a PRIOR, still-valid marker from an earlier successful callback is untouched by a LATER failed write for the same user; the browser's own cookie still passes, tested directly rather than assumed absent", async () => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`google-prior-marker-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);

    // First, real, successful callback — mints a genuine marker.
    setMockExchangeCodeConfig({ kind: "success", user: { id: userId, email, email_confirmed_at: new Date().toISOString() } });
    const firstResponse = await callbackGet(callbackRequest({ code: "auth-code-1", next: "/dashboard", from: "login" }));
    expect(firstResponse.headers.get("location")).toBe("http://localhost/signup/complete");
    const firstCookie = firstResponse.headers.get("set-cookie") ?? "";
    const firstToken = /google_signup_pending=([^;]+)/.exec(firstCookie)?.[1];
    expect(firstToken).toBeTruthy();

    // Second callback for the SAME user (e.g. they abandoned the first
    // completion screen and retried) — this attempt's own write fails.
    setMockExchangeCodeConfig({ kind: "success", user: { id: userId, email, email_confirmed_at: new Date().toISOString() } });
    vi.spyOn(prisma.googleSignupMarker, "upsert").mockRejectedValueOnce(
      new Error("simulated marker write failure, no real DB involved"),
    );
    const secondResponse = await callbackGet(callbackRequest({ code: "auth-code-2", next: "/dashboard", from: "login" }));
    expect(secondResponse.headers.get("location")).toMatch(/^http:\/\/localhost\/signup\/complete\?/);
    // The failed attempt's own response never sets a cookie at all — the
    // real markGoogleSignupPending() throws before reaching its own
    // response.cookies.set() call.
    expect(secondResponse.headers.get("set-cookie")).toBeNull();

    // The first marker's row is untouched — confirmed directly against
    // the real table, not assumed.
    const marker = await prisma.googleSignupMarker.findUnique({ where: { userId } });
    expect(marker?.token).toBe(firstToken);

    // Simulates the browser still holding the first response's cookie
    // (the second, failed response never overwrote or cleared it) —
    // rendering /signup/complete with that same cookie shows the real
    // completion form, not the no-marker screen, because that marker
    // genuinely is still valid.
    setMockGoogleSignupCookie(firstToken!);
    const searchParams = Promise.resolve({});
    const element = await CompleteGoogleSignupPage({ searchParams });
    const markup = renderToStaticMarkup(element);
    expect(markup).toContain("Name your workspace");

    const memberships = await prisma.membership.findMany({ where: { userId } });
    expect(memberships).toHaveLength(0);
  });

  it("Schema-rollout gap — a missing GoogleSignupMarker table during marker issuance is handled exactly like any other write failure: safe redirect, no signOut, nothing created", async () => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`google-schema-gap-write-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockExchangeCodeConfig({ kind: "success", user: { id: userId, email, email_confirmed_at: new Date().toISOString() } });

    // The real shape confirmed against a disposable DB missing exactly
    // this table (see missingGoogleSignupMarkerTableError's own doc
    // comment) — not the generic Error() this suite's other
    // write-failure tests use. This write path's own catch (route.ts)
    // is already generic and needed no code change for this case; this
    // test exists to prove that with the real error shape, not assume it.
    vi.spyOn(prisma.googleSignupMarker, "upsert").mockRejectedValueOnce(missingGoogleSignupMarkerTableError());

    const response = await callbackGet(callbackRequest({ code: "auth-code", next: "/dashboard", from: "login" }));

    expect(response.status).toBeGreaterThanOrEqual(300);
    expect(response.status).toBeLessThan(400);
    const location = response.headers.get("location") ?? "";
    expect(location).toMatch(/^http:\/\/localhost\/signup\/complete\?/);
    expect(toastMessageFrom(location)).toBe("Google sign-in didn't complete. Please try again.");
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(getMockSignOutCalls()).toHaveLength(0);

    const marker = await prisma.googleSignupMarker.findUnique({ where: { userId } });
    expect(marker).toBeNull();
    const memberships = await prisma.membership.findMany({ where: { userId } });
    expect(memberships).toHaveLength(0);
  });

  it("Two independent Google sign-in attempts for the same user (not two tabs sharing one marker) — the later attempt's marker is valid; the earlier, now-overwritten token fails closed rather than silently matching", async () => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`google-two-attempts-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);

    // First attempt: a full, independent round trip through this route
    // (not the same request replayed — a second, later click of
    // "Continue with Google", e.g. after abandoning the first tab).
    setMockExchangeCodeConfig({ kind: "success", user: { id: userId, email, email_confirmed_at: new Date().toISOString() } });
    const firstResponse = await callbackGet(callbackRequest({ code: "auth-code-1", next: "/dashboard", from: "login" }));
    const firstCookie = firstResponse.headers.get("set-cookie") ?? "";
    const firstToken = /google_signup_pending=([^;]+)/.exec(firstCookie)?.[1];
    expect(firstToken).toBeTruthy();

    // Second, later attempt for the SAME user — markGoogleSignupPending
    // upserts by userId, so this overwrites the first attempt's row
    // rather than creating a second one.
    setMockExchangeCodeConfig({ kind: "success", user: { id: userId, email, email_confirmed_at: new Date().toISOString() } });
    const secondResponse = await callbackGet(callbackRequest({ code: "auth-code-2", next: "/dashboard", from: "login" }));
    const secondCookie = secondResponse.headers.get("set-cookie") ?? "";
    const secondToken = /google_signup_pending=([^;]+)/.exec(secondCookie)?.[1];
    expect(secondToken).toBeTruthy();
    expect(secondToken).not.toBe(firstToken);

    // At most one row exists for this user (the upsert never accumulates).
    const marker = await prisma.googleSignupMarker.findUnique({ where: { userId } });
    expect(marker).not.toBeNull();
    expect(marker?.token).toBe(secondToken);
    // The first attempt's own token is no longer the one stored — if a
    // browser somehow ended up presenting it (e.g. network-level
    // reordering delivered the first response's Set-Cookie after the
    // second's), the completion gate would correctly reject it rather
    // than silently treating a stale token as current. This is the
    // intentional, fail-closed tradeoff: the ordinary case (the browser
    // keeps whichever cookie arrived last, matching the last DB write)
    // works correctly; only the narrow, human-timescale-unlikely
    // reordering case costs the visitor a retry, never a security gap.
    expect(marker?.token).not.toBe(firstToken);
  });

  it("an existing staff user (already has an OWNER membership): never shown the completion screen, lands on `next` instead", async () => {
    // fixtures.owner already has an OWNER membership in fixtures.orgA.
    setMockExchangeCodeConfig({
      kind: "success",
      user: { id: fixtures.owner.id, email: fixtures.owner.email, email_confirmed_at: new Date().toISOString() },
    });

    const response = await callbackGet(callbackRequest({ code: "auth-code", next: "/dashboard", from: "login" }));
    expect(response.headers.get("location")).toMatch(/^http:\/\/localhost\/dashboard\?/);
    expect(response.headers.get("location")).not.toContain("/signup/complete");
    // Signup-complete provenance correction — a path that never redirects
    // to /signup/complete has no reason to set its marker either.
    expect(response.headers.get("set-cookie") ?? "").not.toContain("google_signup_pending");
  });

  it("Google Auth Review Correction 1 — an existing MEMBER (not OWNER) is never sent to the completion screen", async () => {
    // fixtures.member has a MEMBER (non-owner) membership in fixtures.orgA.
    const membershipsBefore = await prisma.membership.findMany({ where: { userId: fixtures.member.id } });
    expect(membershipsBefore).toHaveLength(1);

    setMockExchangeCodeConfig({
      kind: "success",
      user: { id: fixtures.member.id, email: fixtures.member.email, email_confirmed_at: new Date().toISOString() },
    });
    const response = await callbackGet(callbackRequest({ code: "auth-code", next: "/dashboard", from: "login" }));

    expect(response.headers.get("location")).not.toContain("/signup/complete");

    const membershipsAfter = await prisma.membership.findMany({ where: { userId: fixtures.member.id } });
    expect(membershipsAfter).toHaveLength(1);
    expect(membershipsAfter[0]?.organizationId).toBe(fixtures.orgA.id);
  });

  it("Google Auth Review Correction 1 — an existing ADMIN (not OWNER) is never sent to the completion screen", async () => {
    // fixtures.admin has an ADMIN (non-owner) membership in fixtures.orgA.
    setMockExchangeCodeConfig({
      kind: "success",
      user: { id: fixtures.admin.id, email: fixtures.admin.email, email_confirmed_at: new Date().toISOString() },
    });
    const response = await callbackGet(callbackRequest({ code: "auth-code", next: "/dashboard", from: "login" }));

    expect(response.headers.get("location")).not.toContain("/signup/complete");

    const membershipsAfter = await prisma.membership.findMany({ where: { userId: fixtures.admin.id } });
    expect(membershipsAfter).toHaveLength(1);
    expect(membershipsAfter[0]?.organizationId).toBe(fixtures.orgA.id);
  });

  it("a user with memberships in several organizations, none of them OWNER, is never sent to the completion screen", async () => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`google-multiorg-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    await prisma.user.create({ data: { id: userId, email, name: "Multi Org" } });
    await prisma.membership.createMany({
      data: [
        { userId, organizationId: fixtures.orgA.id, role: Role.MEMBER },
        { userId, organizationId: fixtures.orgB.id, role: Role.ADMIN },
      ],
    });

    setMockExchangeCodeConfig({ kind: "success", user: { id: userId, email, email_confirmed_at: new Date().toISOString() } });
    const response = await callbackGet(callbackRequest({ code: "auth-code", next: "/dashboard", from: "login" }));

    expect(response.headers.get("location")).not.toContain("/signup/complete");
    const membershipsAfter = await prisma.membership.findMany({ where: { userId } });
    expect(membershipsAfter).toHaveLength(2);
  });

  it("a user whose only membership is in a suspended organization is never sent to the completion screen", async () => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`google-suspended-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    const suspendedOrg = await prisma.organization.create({
      data: { name: "Suspended Org", slug: `suspended-${randomUUID().slice(0, 8)}`, suspendedAt: new Date() },
    });
    createdOrgIds.push(suspendedOrg.id);
    await prisma.user.create({ data: { id: userId, email, name: "Suspended Member" } });
    await prisma.membership.create({ data: { userId, organizationId: suspendedOrg.id, role: Role.MEMBER } });

    setMockExchangeCodeConfig({ kind: "success", user: { id: userId, email, email_confirmed_at: new Date().toISOString() } });
    const response = await callbackGet(callbackRequest({ code: "auth-code", next: "/dashboard", from: "login" }));

    // Never routed to workspace creation — the suspended-membership user is
    // not a "new user" merely because none of their memberships are usable.
    // `next` (the dashboard, in this case) is where the application's own
    // existing resolveActiveOrganizationId() takes over and applies the
    // established unavailable-access redirect — not re-verified by this
    // callback-level test, which only asserts it is never bypassed by a
    // spurious workspace-creation prompt.
    expect(response.headers.get("location")).not.toContain("/signup/complete");
    const membershipsAfter = await prisma.membership.findMany({ where: { userId } });
    expect(membershipsAfter).toHaveLength(1);
  });

  it("an invited user who already has staff membership elsewhere: follows the invitation path, existing membership untouched", async () => {
    // fixtures.member already has a real, pre-existing MEMBER membership in
    // fixtures.orgA — this invitation targets fixtures.orgB instead.
    const invitation = await prisma.invitation.create({
      data: {
        organizationId: fixtures.orgB.id,
        email: fixtures.member.email,
        role: Role.MEMBER,
        token: randomUUID(),
        status: "PENDING",
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        invitedById: fixtures.orgBOwner.id,
      },
    });
    createdInvitationIds.push(invitation.id);

    setMockExchangeCodeConfig({
      kind: "success",
      user: { id: fixtures.member.id, email: fixtures.member.email, email_confirmed_at: new Date().toISOString() },
    });
    const response = await callbackGet(
      callbackRequest({ code: "auth-code", next: "/dashboard", from: "signup", invitationToken: invitation.token }),
    );

    expect(response.headers.get("location")).toMatch(new RegExp(`^http://localhost/invite/${invitation.token}\\?`));
    // No membership granted yet — acceptInvitationAction remains the sole
    // authority for that; the existing orgA membership is untouched and no
    // extra one was created for orgB.
    const membershipsAfter = await prisma.membership.findMany({ where: { userId: fixtures.member.id } });
    expect(membershipsAfter).toHaveLength(1);
    expect(membershipsAfter[0]?.organizationId).toBe(fixtures.orgA.id);
  });

  it("a valid invitation with a matching email: creates only the User row, never an Organization or Membership, and sends them to /invite/<token>", async () => {
    const invitation = await createInvitation(fixtures);
    createdInvitationIds.push(invitation.id);
    const userId = randomUUID();
    createdUserIds.push(userId);
    setMockExchangeCodeConfig({
      kind: "success",
      user: { id: userId, email: invitation.email, email_confirmed_at: new Date().toISOString() },
    });

    const response = await callbackGet(
      callbackRequest({ code: "auth-code", next: "/dashboard", from: "signup", invitationToken: invitation.token }),
    );

    expect(response.headers.get("location")).toMatch(new RegExp(`^http://localhost/invite/${invitation.token}\\?`));
    const user = await prisma.user.findUnique({ where: { id: userId } });
    expect(user?.email).toBe(invitation.email);
    const memberships = await prisma.membership.findMany({ where: { userId } });
    expect(memberships).toHaveLength(0);
  });

  it("an invitation with a mismatched Google email: signs the identity out, grants no User row, and never touches the invitation", async () => {
    const invitation = await createInvitation(fixtures);
    createdInvitationIds.push(invitation.id);
    const userId = randomUUID();
    const wrongEmail = testEmail(`google-wrong-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockExchangeCodeConfig({ kind: "success", user: { id: userId, email: wrongEmail, email_confirmed_at: new Date().toISOString() } });

    const response = await callbackGet(
      callbackRequest({ code: "auth-code", next: "/dashboard", from: "signup", invitationToken: invitation.token }),
    );

    const location = response.headers.get("location") ?? "";
    expect(location).toContain(`http://localhost/signup?invitationToken=${invitation.token}`);
    expect(toastMessageFrom(location)).toBe(
      "That Google account's email doesn't match the invitation. Sign in with the invited email instead.",
    );
    const user = await prisma.user.findUnique({ where: { id: userId } });
    expect(user).toBeNull();
    const signOutCalls = getMockSignOutCalls();
    expect(signOutCalls).toHaveLength(1);
    expect(signOutCalls[0]?.scope).toBe("local");

    const freshInvitation = await prisma.invitation.findUnique({ where: { id: invitation.id } });
    expect(freshInvitation?.status).toBe("PENDING");
  });

  it("Sign-out-reliability correction — invitation mismatch, signOut() throws: lands on /auth/signed-out (not /signup?invitationToken=..., which would auto-provision if still authenticated), invitation untouched, no User row", async () => {
    const invitation = await createInvitation(fixtures);
    createdInvitationIds.push(invitation.id);
    const userId = randomUUID();
    const wrongEmail = testEmail(`google-wrong-signout-throw-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockExchangeCodeConfig({ kind: "success", user: { id: userId, email: wrongEmail, email_confirmed_at: new Date().toISOString() } });
    setMockSignOutFailure({ mode: "throw" });

    const response = await callbackGet(
      callbackRequest({ code: "auth-code", next: "/dashboard", from: "signup", invitationToken: invitation.token }),
    );

    const location = response.headers.get("location") ?? "";
    expect(location).toMatch(/^http:\/\/localhost\/auth\/signed-out\?/);
    expect(toastMessageFrom(location)).toBe(
      "That Google account's email doesn't match the invitation. Sign in with the invited email instead.",
    );
    const user = await prisma.user.findUnique({ where: { id: userId } });
    expect(user).toBeNull();
    // Not silently accepted (no membership) and not discarded (still
    // PENDING, still the real invitation) by any of this.
    const freshInvitation = await prisma.invitation.findUnique({ where: { id: invitation.id } });
    expect(freshInvitation?.status).toBe("PENDING");
    const membership = await prisma.membership.findFirst({ where: { organizationId: invitation.organizationId, userId } });
    expect(membership).toBeNull();
  });

  it("an invalid/expired invitation token: signs out and redirects to plain /signup with a generic error, grants nothing", async () => {
    const userId = randomUUID();
    const email = testEmail(`google-badinvite-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockExchangeCodeConfig({ kind: "success", user: { id: userId, email, email_confirmed_at: new Date().toISOString() } });

    const response = await callbackGet(
      callbackRequest({ code: "auth-code", next: "/dashboard", from: "signup", invitationToken: "not-a-real-token" }),
    );

    expect(response.headers.get("location")).toContain("http://localhost/signup?invitationToken=not-a-real-token&toast=");
    const user = await prisma.user.findUnique({ where: { id: userId } });
    expect(user).toBeNull();
    expect(getMockSignOutCalls()).toHaveLength(1);
  });

  it("Sign-out-reliability correction — invalid invitation token, signOut() resolves with an error: lands on /auth/signed-out (not /signup?invitationToken=..., which would auto-provision if still authenticated), grants nothing", async () => {
    const userId = randomUUID();
    const email = testEmail(`google-badinvite-signout-error-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockExchangeCodeConfig({ kind: "success", user: { id: userId, email, email_confirmed_at: new Date().toISOString() } });
    setMockSignOutFailure({ mode: "resolve_error_no_clear" });

    const response = await callbackGet(
      callbackRequest({ code: "auth-code", next: "/dashboard", from: "signup", invitationToken: "not-a-real-token" }),
    );

    const location = response.headers.get("location") ?? "";
    expect(location).toMatch(/^http:\/\/localhost\/auth\/signed-out\?/);
    expect(toastMessageFrom(location)).toBe("This invitation is no longer available. Please refresh and try again.");
    const user = await prisma.user.findUnique({ where: { id: userId } });
    expect(user).toBeNull();
  });

  it("a Client Portal identity reaching the staff callback: never gets a staff User row or workspace", async () => {
    const portalUserId = randomUUID();
    createdPortalUserIds.push(portalUserId);
    const email = testEmail(`google-portal-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    await prisma.portalUser.create({
      data: { id: portalUserId, clientId: fixtures.clientA.id, email, name: "Portal Identity" },
    });
    setMockExchangeCodeConfig({ kind: "success", user: { id: portalUserId, email, email_confirmed_at: new Date().toISOString() } });

    // getOrCreateUser()'s own existing, unchanged guard calls next/navigation's
    // redirect("/portal") directly — mocked to throw, same as every other
    // Server Action/Route Handler redirect in this suite.
    await expect(
      callbackGet(callbackRequest({ code: "auth-code", next: "/dashboard", from: "login" })),
    ).rejects.toBeInstanceOf(RedirectSignal);

    const user = await prisma.user.findUnique({ where: { id: portalUserId } });
    expect(user).toBeNull();
  });

  it("a provider error (cancellation) never reaches exchangeCodeForSession and redirects back with a generic message", async () => {
    // Deliberately no setMockExchangeCodeConfig() — if the route called it
    // anyway, the mock itself would throw, failing this test loudly.
    const response = await callbackGet(
      callbackRequest({ error: "access_denied", error_description: "The user cancelled", next: "/dashboard", from: "login" }),
    );

    const location = response.headers.get("location") ?? "";
    expect(location).toContain("http://localhost/login?toast=");
    expect(toastMessageFrom(location)).toBe("Google sign-in was cancelled.");
  });

  it("a missing `code` parameter redirects with a generic error and never calls exchangeCodeForSession", async () => {
    const response = await callbackGet(callbackRequest({ next: "/dashboard", from: "signup" }));
    expect(response.headers.get("location")).toContain("http://localhost/signup?toast=");
  });

  it("exchangeCodeForSession failing (expired/invalid code) redirects with a generic error, never the raw Supabase message", async () => {
    setMockExchangeCodeConfig({ kind: "error", message: "invalid grant: code already used" });
    const response = await callbackGet(callbackRequest({ code: "stale-code", next: "/dashboard", from: "login" }));

    const location = response.headers.get("location") ?? "";
    expect(location).toContain("http://localhost/login?toast=");
    expect(location).not.toContain("invalid grant");
  });

  it("a Google identity with no verified email is signed out and rejected", async () => {
    const userId = randomUUID();
    const email = testEmail(`google-unverified-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockExchangeCodeConfig({ kind: "success", user: { id: userId, email, email_confirmed_at: null } });

    const response = await callbackGet(callbackRequest({ code: "auth-code", next: "/dashboard", from: "signup" }));

    expect(response.headers.get("location")).toContain("http://localhost/signup?toast=");
    expect(getMockSignOutCalls()).toHaveLength(1);
    const user = await prisma.user.findUnique({ where: { id: userId } });
    expect(user).toBeNull();
  });

  it("Sign-out-reliability correction — unverified email, signOut() throws: never redirected to /signup (which would auto-provision if still authenticated), lands on /auth/signed-out instead, grants nothing", async () => {
    const userId = randomUUID();
    const email = testEmail(`google-unverified-signout-throw-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockExchangeCodeConfig({ kind: "success", user: { id: userId, email, email_confirmed_at: null } });
    // Mocked: real Supabase's own conditions for signOut() throwing were
    // not reproduced here — this proves this app's handling of that
    // shape, not that Supabase actually throws under any specific
    // real-world condition.
    setMockSignOutFailure({ mode: "throw" });

    const response = await callbackGet(callbackRequest({ code: "auth-code", next: "/dashboard", from: "signup" }));

    const location = response.headers.get("location") ?? "";
    expect(location).toMatch(/^http:\/\/localhost\/auth\/signed-out\?/);
    expect(toastMessageFrom(location)).toBe(
      "Your Google account's email isn't verified. Verify it with Google, then try again, or sign up with email instead.",
    );
    const user = await prisma.user.findUnique({ where: { id: userId } });
    expect(user).toBeNull();
  });

  it("Sign-out-reliability correction — unverified email, signOut() resolves with an error (session left intact): same safe destination, nothing granted", async () => {
    const userId = randomUUID();
    const email = testEmail(`google-unverified-signout-error-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockExchangeCodeConfig({ kind: "success", user: { id: userId, email, email_confirmed_at: null } });
    setMockSignOutFailure({ mode: "resolve_error_no_clear" });

    const response = await callbackGet(callbackRequest({ code: "auth-code", next: "/dashboard", from: "signup" }));

    expect(response.headers.get("location")).toMatch(/^http:\/\/localhost\/auth\/signed-out\?/);
    const user = await prisma.user.findUnique({ where: { id: userId } });
    expect(user).toBeNull();
  });

  it("Sign-out-reliability correction, follow-up — unverified email, signOut() itself succeeds, but the re-check getUser() returns `user: null` with an AMBIGUOUS error: NOT treated as confirmed, lands on /auth/signed-out rather than /signup", async () => {
    const userId = randomUUID();
    const email = testEmail(`google-unverified-ambiguous-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockExchangeCodeConfig({ kind: "success", user: { id: userId, email, email_confirmed_at: null } });
    // signOut() itself succeeds (no setMockSignOutFailure) — this is the
    // actual bug this test exists to catch: the original implementation
    // checked only `!user` on the re-check and would have treated this
    // exact shape as confirmed, purely because user happened to be null.
    setMockGetUserFailure({ mode: "other_error" });

    const response = await callbackGet(callbackRequest({ code: "auth-code", next: "/dashboard", from: "signup" }));

    expect(response.headers.get("location")).toMatch(/^http:\/\/localhost\/auth\/signed-out\?/);
    const user = await prisma.user.findUnique({ where: { id: userId } });
    expect(user).toBeNull();
  });

  it("Sign-out-reliability correction, follow-up — unverified email, the real AuthSessionMissingError IS treated as confirmed, reaching the normal /signup destination", async () => {
    const userId = randomUUID();
    const email = testEmail(`google-unverified-session-missing-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockExchangeCodeConfig({ kind: "success", user: { id: userId, email, email_confirmed_at: null } });
    setMockGetUserFailure({ mode: "session_missing" });

    const response = await callbackGet(callbackRequest({ code: "auth-code", next: "/dashboard", from: "signup" }));

    expect(response.headers.get("location")).toContain("http://localhost/signup?toast=");
    const user = await prisma.user.findUnique({ where: { id: userId } });
    expect(user).toBeNull();
  });

  it("an unsafe `next` parameter is sanitized to the safe default rather than ever reflected back", async () => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`google-unsafe-next-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockExchangeCodeConfig({ kind: "success", user: { id: userId, email, email_confirmed_at: new Date().toISOString() } });

    const response = await callbackGet(
      callbackRequest({ code: "auth-code", next: "//evil.example.com", from: "signup" }),
    );

    // Sanitized to the default "/dashboard" before being handed to
    // /signup/complete — never passed through, and /signup/complete omits
    // its own `next` param entirely when it's already the default.
    expect(response.headers.get("location")).toBe("http://localhost/signup/complete");
  });
});
