import { describe, expect, it, vi } from "vitest";

// Platform Admin consistency fix: organizations.ts now transitively
// imports "server-only" (via ./provider-availability and
// ./free-beta-mode) — see billing-entitlements.test.ts's own identical
// header comment for why this needs neutralizing here rather than
// disabling the guard globally.
vi.mock("server-only", () => ({}));

import {
  classifyOrganizationLifecycle,
  resolveEffectiveLifecycleStatus,
  parseOrganizationListParams,
  buildOrganizationWhere,
  buildOrganizationOrderBy,
  ORGANIZATION_LIFECYCLE_STATUSES,
} from "@/lib/platform-admin/queries/organizations";
import type { SubscriptionStateInput } from "@/lib/billing/access-mode";

const NOW = new Date("2026-06-15T12:00:00.000Z");

// No override active — today's pre-existing, fully-launched-product
// behavior (a real billing provider configured, free beta mode off).
const NO_OVERRIDE = { providerConfigured: true, freeBetaMode: false };

function sub(overrides: Partial<SubscriptionStateInput> & { status: SubscriptionStateInput["status"] }): SubscriptionStateInput {
  return {
    trialEndsAt: new Date("2026-01-01T00:00:00.000Z"),
    currentPeriodEnd: null,
    gracePeriodEndsAt: null,
    ...overrides,
  };
}

describe("classifyOrganizationLifecycle", () => {
  it("no Subscription row at all -> LEGACY, never PAID", () => {
    expect(classifyOrganizationLifecycle(null, NOW)).toBe("LEGACY");
  });

  describe("TRIALING", () => {
    it("trial not yet ended -> TRIAL", () => {
      const s = sub({ status: "TRIALING", trialEndsAt: new Date(NOW.getTime() + 1000) });
      expect(classifyOrganizationLifecycle(s, NOW)).toBe("TRIAL");
    });

    it("boundary: trialEndsAt exactly now -> TRIAL (inclusive, matches computeAccessMode)", () => {
      const s = sub({ status: "TRIALING", trialEndsAt: NOW });
      expect(classifyOrganizationLifecycle(s, NOW)).toBe("TRIAL");
    });

    it("trial ended -> EXPIRED", () => {
      const s = sub({ status: "TRIALING", trialEndsAt: new Date(NOW.getTime() - 1) });
      expect(classifyOrganizationLifecycle(s, NOW)).toBe("EXPIRED");
    });
  });

  it("ACTIVE -> PAID", () => {
    const s = sub({ status: "ACTIVE" });
    expect(classifyOrganizationLifecycle(s, NOW)).toBe("PAID");
  });

  describe("PAST_DUE", () => {
    it("still within grace period -> PAID", () => {
      const s = sub({ status: "PAST_DUE", gracePeriodEndsAt: new Date(NOW.getTime() + 1000) });
      expect(classifyOrganizationLifecycle(s, NOW)).toBe("PAID");
    });

    it("boundary: gracePeriodEndsAt exactly now -> PAID (inclusive)", () => {
      const s = sub({ status: "PAST_DUE", gracePeriodEndsAt: NOW });
      expect(classifyOrganizationLifecycle(s, NOW)).toBe("PAID");
    });

    it("grace period exhausted -> SUSPENDED", () => {
      const s = sub({ status: "PAST_DUE", gracePeriodEndsAt: new Date(NOW.getTime() - 1) });
      expect(classifyOrganizationLifecycle(s, NOW)).toBe("SUSPENDED");
    });

    it("no gracePeriodEndsAt set at all -> SUSPENDED (conservative default, matches computeAccessMode)", () => {
      const s = sub({ status: "PAST_DUE", gracePeriodEndsAt: null });
      expect(classifyOrganizationLifecycle(s, NOW)).toBe("SUSPENDED");
    });
  });

  it("UNPAID -> SUSPENDED, always", () => {
    const s = sub({ status: "UNPAID" });
    expect(classifyOrganizationLifecycle(s, NOW)).toBe("SUSPENDED");
  });

  describe("CANCELED — kept distinct from SUSPENDED", () => {
    it("still within the paid period -> PAID", () => {
      const s = sub({ status: "CANCELED", currentPeriodEnd: new Date(NOW.getTime() + 1000) });
      expect(classifyOrganizationLifecycle(s, NOW)).toBe("PAID");
    });

    it("boundary: currentPeriodEnd exactly now -> PAID (inclusive)", () => {
      const s = sub({ status: "CANCELED", currentPeriodEnd: NOW });
      expect(classifyOrganizationLifecycle(s, NOW)).toBe("PAID");
    });

    it("period lapsed -> CANCELED, never SUSPENDED", () => {
      const s = sub({ status: "CANCELED", currentPeriodEnd: new Date(NOW.getTime() - 1) });
      expect(classifyOrganizationLifecycle(s, NOW)).toBe("CANCELED");
    });

    it("no currentPeriodEnd set at all -> CANCELED", () => {
      const s = sub({ status: "CANCELED", currentPeriodEnd: null });
      expect(classifyOrganizationLifecycle(s, NOW)).toBe("CANCELED");
    });
  });

  it("INCOMPLETE -> PAID (unreachable in practice today, kept for exhaustiveness)", () => {
    const s = sub({ status: "INCOMPLETE" });
    expect(classifyOrganizationLifecycle(s, NOW)).toBe("PAID");
  });

  it("ARCHIVED is a valid output type but no input produces it today", () => {
    expect(ORGANIZATION_LIFECYCLE_STATUSES).toContain("ARCHIVED");
  });
});

describe("parseOrganizationListParams", () => {
  it("defaults: empty q, no status, createdAt desc, page 1", () => {
    const params = parseOrganizationListParams({});
    expect(params).toEqual({
      q: "",
      status: undefined,
      sortField: "createdAt",
      sortDir: "desc",
      sortCombined: "createdAt:desc",
      page: 1,
    });
  });

  it("reads q, trimmed", () => {
    expect(parseOrganizationListParams({ q: "  acme  " }).q).toBe("acme");
  });

  it("accepts every valid status value", () => {
    for (const status of ORGANIZATION_LIFECYCLE_STATUSES) {
      expect(parseOrganizationListParams({ status }).status).toBe(status);
    }
  });

  it("an invalid status falls back to undefined (no filter)", () => {
    expect(parseOrganizationListParams({ status: "NOT_A_REAL_STATUS" }).status).toBeUndefined();
  });

  it("accepts name sort ascending", () => {
    const params = parseOrganizationListParams({ sort: "name:asc" });
    expect(params.sortField).toBe("name");
    expect(params.sortDir).toBe("asc");
  });

  it("an invalid sort field falls back to the default field, independent of direction — parseSortParam's own documented shape", () => {
    const params = parseOrganizationListParams({ sort: "notAField:asc" });
    expect(params.sortField).toBe("createdAt");
    expect(params.sortDir).toBe("asc");
    expect(params.sortCombined).toBe("createdAt:asc");
  });

  it("page below 1 falls back to 1", () => {
    expect(parseOrganizationListParams({ page: "0" }).page).toBe(1);
    expect(parseOrganizationListParams({ page: "-5" }).page).toBe(1);
  });
});

describe("buildOrganizationWhere", () => {
  it("no q, no status -> empty where (matches every organization)", () => {
    expect(buildOrganizationWhere({ q: "", status: undefined }, NOW, NO_OVERRIDE)).toEqual({});
  });

  it("q only -> OR across name/slug/owner email", () => {
    const where = buildOrganizationWhere({ q: "acme", status: undefined }, NOW, NO_OVERRIDE);
    expect(where.OR).toEqual([
      { name: { contains: "acme", mode: "insensitive" } },
      { slug: { contains: "acme", mode: "insensitive" } },
      { memberships: { some: { role: "OWNER", user: { email: { contains: "acme", mode: "insensitive" } } } } },
    ]);
  });

  it("TRIAL -> TRIALING with trialEndsAt in the future", () => {
    const where = buildOrganizationWhere({ q: "", status: "TRIAL" }, NOW, NO_OVERRIDE);
    expect(where.subscription).toEqual({ status: "TRIALING", trialEndsAt: { gte: NOW } });
  });

  it("EXPIRED -> TRIALING with trialEndsAt in the past", () => {
    const where = buildOrganizationWhere({ q: "", status: "EXPIRED" }, NOW, NO_OVERRIDE);
    expect(where.subscription).toEqual({ status: "TRIALING", trialEndsAt: { lt: NOW } });
  });

  it("PAID -> ACTIVE, INCOMPLETE, in-grace PAST_DUE, or in-period CANCELED", () => {
    const where = buildOrganizationWhere({ q: "", status: "PAID" }, NOW, NO_OVERRIDE);
    expect(where.subscription!.OR).toEqual([
      { status: "ACTIVE" },
      { status: "INCOMPLETE" },
      { status: "PAST_DUE", gracePeriodEndsAt: { gte: NOW } },
      { status: "CANCELED", currentPeriodEnd: { gte: NOW } },
    ]);
  });

  it("SUSPENDED -> UNPAID, or PAST_DUE with grace lapsed/unset", () => {
    const where = buildOrganizationWhere({ q: "", status: "SUSPENDED" }, NOW, NO_OVERRIDE);
    expect(where.subscription!.OR).toEqual([
      { status: "UNPAID" },
      { status: "PAST_DUE", OR: [{ gracePeriodEndsAt: null }, { gracePeriodEndsAt: { lt: NOW } }] },
    ]);
  });

  it("CANCELED -> status CANCELED with currentPeriodEnd lapsed/unset", () => {
    const where = buildOrganizationWhere({ q: "", status: "CANCELED" }, NOW, NO_OVERRIDE);
    expect(where.subscription).toEqual({
      status: "CANCELED",
      OR: [{ currentPeriodEnd: null }, { currentPeriodEnd: { lt: NOW } }],
    });
  });

  it("LEGACY -> no Subscription row", () => {
    const where = buildOrganizationWhere({ q: "", status: "LEGACY" }, NOW, NO_OVERRIDE);
    expect(where.subscription).toBeNull();
  });

  it("ARCHIVED -> always-empty result set (no archiving concept exists yet)", () => {
    const where = buildOrganizationWhere({ q: "", status: "ARCHIVED" }, NOW, NO_OVERRIDE);
    expect(where.id).toEqual({ in: [] });
  });

  it("FREE_BETA -> always-empty when free beta mode is off (nothing is ever classified into it — the narrower override is UNENFORCED's job, never this bucket's)", () => {
    const where = buildOrganizationWhere({ q: "", status: "FREE_BETA" }, NOW, NO_OVERRIDE);
    expect(where.id).toEqual({ in: [] });
  });

  it("UNENFORCED -> always-empty when no override is active", () => {
    const where = buildOrganizationWhere({ q: "", status: "UNENFORCED" }, NOW, NO_OVERRIDE);
    expect(where.id).toEqual({ in: [] });
  });

  it("q and status combine (both conditions present)", () => {
    const where = buildOrganizationWhere({ q: "acme", status: "TRIAL" }, NOW, NO_OVERRIDE);
    expect(where.subscription).toEqual({ status: "TRIALING", trialEndsAt: { gte: NOW } });
    expect(where.OR).toBeDefined();
  });

  describe("free beta mode active (unconditional override, including unexpired TRIAL)", () => {
    const FREE_BETA_OVERRIDE = { providerConfigured: true, freeBetaMode: true };

    it("TRIAL becomes always-empty — Free Beta Mode's own meaning ('no trial is offered') reaches an unexpired trial too, not only an expired one", () => {
      const where = buildOrganizationWhere({ q: "", status: "TRIAL" }, NOW, FREE_BETA_OVERRIDE);
      expect(where.id).toEqual({ in: [] });
    });

    it("EXPIRED becomes always-empty", () => {
      const where = buildOrganizationWhere({ q: "", status: "EXPIRED" }, NOW, FREE_BETA_OVERRIDE);
      expect(where.id).toEqual({ in: [] });
    });

    it("SUSPENDED becomes always-empty", () => {
      const where = buildOrganizationWhere({ q: "", status: "SUSPENDED" }, NOW, FREE_BETA_OVERRIDE);
      expect(where.id).toEqual({ in: [] });
    });

    it("CANCELED becomes always-empty", () => {
      const where = buildOrganizationWhere({ q: "", status: "CANCELED" }, NOW, FREE_BETA_OVERRIDE);
      expect(where.id).toEqual({ in: [] });
    });

    it("UNENFORCED stays always-empty — that's the narrower, non-free-beta override's own bucket, and free beta mode (unconditional) takes precedence regardless of providerConfigured", () => {
      const where = buildOrganizationWhere({ q: "", status: "UNENFORCED" }, NOW, FREE_BETA_OVERRIDE);
      expect(where.id).toEqual({ in: [] });
    });

    it("FREE_BETA matches every TRIALING row (expired or not) plus what SUSPENDED/CANCELED would have matched, combined", () => {
      const where = buildOrganizationWhere({ q: "", status: "FREE_BETA" }, NOW, FREE_BETA_OVERRIDE);
      expect(where.subscription!.OR).toEqual([
        { status: "TRIALING" },
        { status: "UNPAID" },
        { status: "PAST_DUE", OR: [{ gracePeriodEndsAt: null }, { gracePeriodEndsAt: { lt: NOW } }] },
        { status: "CANCELED", OR: [{ currentPeriodEnd: null }, { currentPeriodEnd: { lt: NOW } }] },
      ]);
    });

    it("PAID and LEGACY are unaffected — independently true facts, not subscription-enforcement state", () => {
      expect(buildOrganizationWhere({ q: "", status: "LEGACY" }, NOW, FREE_BETA_OVERRIDE).subscription).toBeNull();
    });
  });

  describe("provider unconfigured, free beta mode off (narrow override — UNENFORCED, never FREE_BETA)", () => {
    const PROVIDER_UNCONFIGURED = { providerConfigured: false, freeBetaMode: false };

    it("TRIAL (unexpired) is unaffected — the narrow override only ever rescues a calendar-expired trial", () => {
      const where = buildOrganizationWhere({ q: "", status: "TRIAL" }, NOW, PROVIDER_UNCONFIGURED);
      expect(where.subscription).toEqual({ status: "TRIALING", trialEndsAt: { gte: NOW } });
    });

    it("EXPIRED becomes always-empty (the narrow override reaches TRIALING-expired)", () => {
      const where = buildOrganizationWhere({ q: "", status: "EXPIRED" }, NOW, PROVIDER_UNCONFIGURED);
      expect(where.id).toEqual({ in: [] });
    });

    it("SUSPENDED is unaffected — the narrow override never reaches it", () => {
      const where = buildOrganizationWhere({ q: "", status: "SUSPENDED" }, NOW, PROVIDER_UNCONFIGURED);
      expect(where.subscription!.OR).toEqual([
        { status: "UNPAID" },
        { status: "PAST_DUE", OR: [{ gracePeriodEndsAt: null }, { gracePeriodEndsAt: { lt: NOW } }] },
      ]);
    });

    it("CANCELED is unaffected — the narrow override never reaches it", () => {
      const where = buildOrganizationWhere({ q: "", status: "CANCELED" }, NOW, PROVIDER_UNCONFIGURED);
      expect(where.subscription).toEqual({
        status: "CANCELED",
        OR: [{ currentPeriodEnd: null }, { currentPeriodEnd: { lt: NOW } }],
      });
    });

    it("FREE_BETA stays always-empty — this isn't actually free beta mode", () => {
      const where = buildOrganizationWhere({ q: "", status: "FREE_BETA" }, NOW, PROVIDER_UNCONFIGURED);
      expect(where.id).toEqual({ in: [] });
    });

    it("UNENFORCED matches exactly the TRIALING-expired set", () => {
      const where = buildOrganizationWhere({ q: "", status: "UNENFORCED" }, NOW, PROVIDER_UNCONFIGURED);
      expect(where.subscription).toEqual({ status: "TRIALING", trialEndsAt: { lt: NOW } });
    });
  });
});

describe("resolveEffectiveLifecycleStatus", () => {
  describe("free beta mode off, no override active — every bucket passes through unchanged", () => {
    it("TRIAL, PAID, LEGACY (already FULL_ACCESS, no override to apply)", () => {
      expect(resolveEffectiveLifecycleStatus("TRIAL", "FULL_ACCESS", "FULL_ACCESS", false)).toBe("TRIAL");
      expect(resolveEffectiveLifecycleStatus("PAID", "FULL_ACCESS", "FULL_ACCESS", false)).toBe("PAID");
      expect(resolveEffectiveLifecycleStatus("LEGACY", "FULL_ACCESS", "FULL_ACCESS", false)).toBe("LEGACY");
    });

    it("EXPIRED, SUSPENDED, CANCELED (raw and effective agree on degraded access)", () => {
      expect(resolveEffectiveLifecycleStatus("EXPIRED", "READ_ONLY", "READ_ONLY", false)).toBe("EXPIRED");
      expect(resolveEffectiveLifecycleStatus("SUSPENDED", "READ_ONLY", "READ_ONLY", false)).toBe("SUSPENDED");
      expect(resolveEffectiveLifecycleStatus("CANCELED", "READ_ONLY", "READ_ONLY", false)).toBe("CANCELED");
    });
  });

  describe("free beta mode ON — unconditional on AccessMode, reaches TRIAL even when access never changed", () => {
    it("TRIAL becomes FREE_BETA even though its own raw access was already FULL_ACCESS — the exact gap this correction closes: 'no trial is offered right now' is true regardless of whether this org's own trial happens to still be unexpired", () => {
      expect(resolveEffectiveLifecycleStatus("TRIAL", "FULL_ACCESS", "FULL_ACCESS", true)).toBe("FREE_BETA");
    });

    it("EXPIRED, SUSPENDED, CANCELED become FREE_BETA (access did genuinely change here too)", () => {
      expect(resolveEffectiveLifecycleStatus("EXPIRED", "READ_ONLY", "FULL_ACCESS", true)).toBe("FREE_BETA");
      expect(resolveEffectiveLifecycleStatus("SUSPENDED", "READ_ONLY", "FULL_ACCESS", true)).toBe("FREE_BETA");
      expect(resolveEffectiveLifecycleStatus("CANCELED", "READ_ONLY", "FULL_ACCESS", true)).toBe("FREE_BETA");
    });

    it("PAID and LEGACY are never touched, even under free beta mode — independently true facts, not subscription-enforcement state", () => {
      expect(resolveEffectiveLifecycleStatus("PAID", "FULL_ACCESS", "FULL_ACCESS", true)).toBe("PAID");
      expect(resolveEffectiveLifecycleStatus("LEGACY", "FULL_ACCESS", "FULL_ACCESS", true)).toBe("LEGACY");
    });
  });

  describe("free beta mode off, but AccessMode still changed — the narrower, non-free-beta override", () => {
    it("relabels to UNENFORCED, never FREE_BETA — that product mode isn't actually active", () => {
      expect(resolveEffectiveLifecycleStatus("EXPIRED", "READ_ONLY", "FULL_ACCESS", false)).toBe("UNENFORCED");
    });

    it("relabels any non-FULL_ACCESS raw mode upgraded to FULL_ACCESS, not only READ_ONLY (e.g. the unreachable-in-practice LIMITED_WRITES case classifyOrganizationLifecycle's own INCOMPLETE branch documents)", () => {
      expect(resolveEffectiveLifecycleStatus("PAID", "LIMITED_WRITES", "FULL_ACCESS", false)).toBe("UNENFORCED");
    });
  });
});

describe("buildOrganizationOrderBy", () => {
  it("createdAt desc", () => {
    expect(buildOrganizationOrderBy({ sortField: "createdAt", sortDir: "desc" })).toEqual({ createdAt: "desc" });
  });

  it("name asc", () => {
    expect(buildOrganizationOrderBy({ sortField: "name", sortDir: "asc" })).toEqual({ name: "asc" });
  });
});
