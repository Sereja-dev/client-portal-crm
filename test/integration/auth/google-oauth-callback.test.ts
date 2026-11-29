import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma/enums";
import { GET as callbackGet } from "@/app/auth/callback/route";
import { seedTestData, cleanupTestData, type TestFixtures } from "../../fixtures/seed";
import { testEmail } from "../../support/run-id";
import { TEST_EMAIL_DOMAIN } from "../../support/env";
import { setMockExchangeCodeConfig, getMockSignOutCalls, resetAuthMock } from "../../support/auth-mock";
import { RedirectSignal, resetNavigationMock } from "../../support/navigation-mock";

/** Reads a one-shot toast query param off a redirect Location header, decoded (never a literal string/encoding comparison — withToast() uses URLSearchParams, whose encoding differs from encodeURIComponent). */
function toastMessageFrom(location: string): string | null {
  return new URL(location).searchParams.get("toast");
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
  });

  afterAll(async () => {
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

    const user = await prisma.user.findUnique({ where: { id: userId } });
    expect(user?.email).toBe(email);
    const memberships = await prisma.membership.findMany({ where: { userId } });
    expect(memberships).toHaveLength(0);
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
