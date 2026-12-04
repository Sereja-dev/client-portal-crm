import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { listOrganizations, parseOrganizationListParams } from "@/lib/platform-admin/queries/organizations";
import { getOrganizationDetail } from "@/lib/platform-admin/queries/organization-detail";
import { getPlatformDashboardData } from "@/lib/platform-admin/queries/platform-dashboard";
import { setMockAuthUser, resetAuthMock } from "../../support/auth-mock";

/**
 * Platform Admin consistency fix. Proves the real, end-to-end wiring —
 * not just the pure functions already covered by organization-explorer-
 * query.test.ts's own unit tests — against a real test-database
 * organization: the Organization Explorer list, its detail page, and the
 * dashboard KPIs must never show "Expired"/"Suspended"/"Canceled"/
 * "Read Only" for an organization the app is actually, currently granting
 * full access.
 *
 * This integration environment's own billing provider resolves to
 * UnconfiguredBillingProvider by default (no TEST_MODE, no BILLING_*
 * vars set for vitest) — independently confirmed empirically before
 * writing this file, not assumed. That alone already activates the
 * narrower provider-unconfigured override for a TRIALING-expired
 * subscription (see access-mode.ts's own resolveEffectiveAccessMode doc
 * comment), so the EXPIRED cases below need no FREE_BETA_MODE toggle at
 * all — they prove the baseline, always-on override. The SUSPENDED/
 * CANCELED cases, which that narrower override deliberately never
 * reaches, toggle FREE_BETA_MODE explicitly (mirrors
 * enforcement.test.ts's own established process.env.FREE_BETA_MODE
 * toggle-and-restore pattern) to prove the broader, unconditional one.
 */

const PLATFORM_ADMIN_TEST_EMAIL = "platform-admin-free-beta-consistency-test@example.com";
const ORIGINAL_PLATFORM_ADMIN_EMAILS = process.env.PLATFORM_ADMIN_EMAILS;
const ORIGINAL_FREE_BETA_MODE = process.env.FREE_BETA_MODE;

beforeAll(() => {
  process.env.PLATFORM_ADMIN_EMAILS = PLATFORM_ADMIN_TEST_EMAIL;
});

afterEach(() => {
  resetAuthMock();
  if (ORIGINAL_FREE_BETA_MODE === undefined) delete process.env.FREE_BETA_MODE;
  else process.env.FREE_BETA_MODE = ORIGINAL_FREE_BETA_MODE;
});

afterAll(() => {
  if (ORIGINAL_PLATFORM_ADMIN_EMAILS === undefined) delete process.env.PLATFORM_ADMIN_EMAILS;
  else process.env.PLATFORM_ADMIN_EMAILS = ORIGINAL_PLATFORM_ADMIN_EMAILS;
});

function asPlatformAdmin() {
  setMockAuthUser({ id: randomUUID(), email: PLATFORM_ADMIN_TEST_EMAIL });
}

async function createOrgWithSubscription(data: {
  planKey: string;
  status: "TRIALING" | "UNPAID" | "CANCELED";
  trialEndsAt?: Date;
  currentPeriodEnd?: Date | null;
}) {
  const org = await prisma.organization.create({
    data: { name: `Free-beta consistency test org ${randomUUID().slice(0, 8)}`, slug: `free-beta-consistency-${randomUUID().slice(0, 8)}` },
  });
  const now = new Date();
  await prisma.subscription.create({
    data: {
      organizationId: org.id,
      planKey: data.planKey,
      status: data.status,
      trialStartedAt: now,
      trialEndsAt: data.trialEndsAt ?? now,
      currentPeriodEnd: data.currentPeriodEnd ?? null,
    },
  });
  return org;
}

async function cleanupOrg(org: { id: string }) {
  await prisma.organization.delete({ where: { id: org.id } });
}

const PAST = new Date(Date.now() - 24 * 60 * 60 * 1000);

describe("baseline (no FREE_BETA_MODE set) — the always-on, narrower provider-unconfigured override", () => {
  it("listOrganizations: a calendar-expired TRIALING org shows as FREE_BETA/FULL_ACCESS, not EXPIRED/READ_ONLY", async () => {
    asPlatformAdmin();
    const org = await createOrgWithSubscription({ planKey: "TRIAL", status: "TRIALING", trialEndsAt: PAST });
    try {
      const { organizations } = await listOrganizations(parseOrganizationListParams({}), new Date());
      const row = organizations.find((o) => o.id === org.id);
      expect(row?.lifecycleStatus).toBe("FREE_BETA");
      expect(row?.accessMode).toBe("FULL_ACCESS");
    } finally {
      await cleanupOrg(org);
    }
  });

  it("listOrganizations: the same org is excluded by status=EXPIRED and included by status=FREE_BETA", async () => {
    asPlatformAdmin();
    const org = await createOrgWithSubscription({ planKey: "TRIAL", status: "TRIALING", trialEndsAt: PAST });
    try {
      const expired = await listOrganizations(parseOrganizationListParams({ status: "EXPIRED" }), new Date());
      expect(expired.organizations.some((o) => o.id === org.id)).toBe(false);

      const freeBeta = await listOrganizations(parseOrganizationListParams({ status: "FREE_BETA" }), new Date());
      expect(freeBeta.organizations.some((o) => o.id === org.id)).toBe(true);
    } finally {
      await cleanupOrg(org);
    }
  });

  it("getOrganizationDetail: lifecycleStatus and entitlements.accessMode never contradict each other", async () => {
    asPlatformAdmin();
    const org = await createOrgWithSubscription({ planKey: "TRIAL", status: "TRIALING", trialEndsAt: PAST });
    try {
      const detail = await getOrganizationDetail(org.id, new Date());
      expect(detail?.lifecycleStatus).toBe("FREE_BETA");
      expect(detail?.entitlements.accessMode).toBe("FULL_ACCESS");
    } finally {
      await cleanupOrg(org);
    }
  });

  it("getPlatformDashboardData: a calendar-expired TRIALING org is counted in activeTrials, never expiredTrials", async () => {
    asPlatformAdmin();
    const before = await getPlatformDashboardData(new Date());
    const org = await createOrgWithSubscription({ planKey: "TRIAL", status: "TRIALING", trialEndsAt: PAST });
    try {
      const after = await getPlatformDashboardData(new Date());
      expect(after.kpis.activeTrials).toBe(before.kpis.activeTrials + 1);
      expect(after.kpis.expiredTrials).toBe(before.kpis.expiredTrials);
    } finally {
      await cleanupOrg(org);
    }
  });
});

describe("FREE_BETA_MODE=true — the broader, unconditional override (reaches SUSPENDED/CANCELED, which the narrow one never does)", () => {
  it("listOrganizations: an UNPAID (raw SUSPENDED) org shows as FREE_BETA/FULL_ACCESS", async () => {
    asPlatformAdmin();
    const org = await createOrgWithSubscription({ planKey: "STARTER", status: "UNPAID" });
    try {
      process.env.FREE_BETA_MODE = "true";
      const { organizations } = await listOrganizations(parseOrganizationListParams({}), new Date());
      const row = organizations.find((o) => o.id === org.id);
      expect(row?.lifecycleStatus).toBe("FREE_BETA");
      expect(row?.accessMode).toBe("FULL_ACCESS");

      const suspended = await listOrganizations(parseOrganizationListParams({ status: "SUSPENDED" }), new Date());
      expect(suspended.organizations.some((o) => o.id === org.id)).toBe(false);
      const freeBeta = await listOrganizations(parseOrganizationListParams({ status: "FREE_BETA" }), new Date());
      expect(freeBeta.organizations.some((o) => o.id === org.id)).toBe(true);
    } finally {
      await cleanupOrg(org);
    }
  });

  it("listOrganizations: a period-ended CANCELED org shows as FREE_BETA/FULL_ACCESS", async () => {
    asPlatformAdmin();
    const org = await createOrgWithSubscription({ planKey: "STARTER", status: "CANCELED", currentPeriodEnd: PAST });
    try {
      process.env.FREE_BETA_MODE = "true";
      const { organizations } = await listOrganizations(parseOrganizationListParams({}), new Date());
      const row = organizations.find((o) => o.id === org.id);
      expect(row?.lifecycleStatus).toBe("FREE_BETA");
      expect(row?.accessMode).toBe("FULL_ACCESS");
    } finally {
      await cleanupOrg(org);
    }
  });

  it("getOrganizationDetail: an UNPAID org's lifecycleStatus and accessMode agree under FREE_BETA_MODE", async () => {
    asPlatformAdmin();
    const org = await createOrgWithSubscription({ planKey: "STARTER", status: "UNPAID" });
    try {
      process.env.FREE_BETA_MODE = "true";
      const detail = await getOrganizationDetail(org.id, new Date());
      expect(detail?.lifecycleStatus).toBe("FREE_BETA");
      expect(detail?.entitlements.accessMode).toBe("FULL_ACCESS");
    } finally {
      await cleanupOrg(org);
    }
  });

  it("without FREE_BETA_MODE, the same UNPAID org is correctly SUSPENDED/READ_ONLY — the broader override is genuinely conditional", async () => {
    asPlatformAdmin();
    const org = await createOrgWithSubscription({ planKey: "STARTER", status: "UNPAID" });
    try {
      const detail = await getOrganizationDetail(org.id, new Date());
      expect(detail?.lifecycleStatus).toBe("SUSPENDED");
      expect(detail?.entitlements.accessMode).toBe("READ_ONLY");
    } finally {
      await cleanupOrg(org);
    }
  });
});
