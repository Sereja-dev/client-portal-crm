import { randomUUID } from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma/enums";
import CompleteGoogleSignupPage from "@/app/(auth)/signup/complete/page";
import { completeGoogleSignup } from "@/app/(auth)/signup/complete/actions";
import { acceptInvitationAction } from "@/app/invite/[token]/actions";
import { seedTestData, cleanupTestData, type TestFixtures } from "../../fixtures/seed";
import { testEmail } from "../../support/run-id";
import { TEST_EMAIL_DOMAIN } from "../../support/env";
import { setMockAuthUser, resetAuthMock } from "../../support/auth-mock";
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

  it("renders the form, showing the signed-in email, for a new identity with no workspace yet", async () => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    const email = testEmail(`complete-new-${randomUUID().slice(0, 8)}`, TEST_EMAIL_DOMAIN, fixtures.runId);
    setMockAuthUser({ id: userId, email });

    const markup = await renderCompletePage();

    expect(markup).toContain("Name your workspace");
    expect(markup).toContain(email);
    expect(markup).toContain("organizationName");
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
