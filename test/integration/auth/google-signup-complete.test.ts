import { randomUUID } from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma/enums";
import CompleteGoogleSignupPage from "@/app/(auth)/signup/complete/page";
import { completeGoogleSignup } from "@/app/(auth)/signup/complete/actions";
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

  beforeAll(async () => {
    fixtures = await seedTestData();
  });

  afterEach(() => {
    resetAuthMock();
    resetNavigationMock();
  });

  afterAll(async () => {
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

    // Two "tabs" racing the same completion — getOrCreateOrganizationId's
    // own existing transaction + unique-constraint + P2002-retry handles
    // this exactly like any other concurrent first-login provisioning race
    // already covered elsewhere in this suite.
    await Promise.all([attempt(), attempt()]);

    const memberships = await prisma.membership.findMany({ where: { userId, role: Role.OWNER } });
    expect(memberships).toHaveLength(1);
  });
});
