import { prisma } from "@/lib/prisma";
import { requirePlatformAdmin } from "@/lib/platform-admin/authorization";
import { computeAccessMode, isAccessOverrideActive, type SubscriptionStateInput } from "@/lib/billing/access-mode";
import { getBillingProviderAvailability } from "@/lib/billing/provider-availability";
import { isFreeBetaModeEnabled } from "@/lib/billing/free-beta-mode";
import { DEFAULT_FREE_PLAN_KEY } from "@/lib/billing/plans";
import { buildOrganizationWhere } from "./organizations";

export type PlatformDashboardKpis = {
  organizations: number;
  activeTrials: number;
  expiredTrials: number;
  /**
   * Platform Admin consistency fix, corrected wording. Every
   * organization currently shown as the Organization Explorer's own
   * FREE_BETA lifecycle bucket — TRIALING (expired or not), UNPAID, or
   * an ended PAST_DUE/CANCELED — while Free Beta Mode is genuinely
   * active (never the narrower provider-unconfigured-only override,
   * which gets no dashboard KPI of its own — see access-mode.ts's own
   * resolveEffectiveAccessMode doc comment for why the two are kept
   * distinct). Computed via the exact same buildOrganizationWhere()
   * filter the list page's own "Free Beta" status filter uses — never a
   * second, independently-derived count — so this number always equals
   * what clicking that filter there would show.
   *
   * Deliberately never named with the word "trial": Free Beta Mode's
   * own product meaning is "no trial is being offered right now, full
   * stop," and this count is not limited to organizations whose own
   * Subscription happens to be trial-shaped — labeling it that way
   * would risk implying customers are currently on a trial. See
   * `activeTrials`/`expiredTrials` above, which both correctly report 0
   * while this is nonzero.
   */
  freeBetaOrganizations: number;
  activeSubscriptions: number;
  /**
   * Aqenra Free plan — organizations currently provisioned on the FREE
   * plan (src/lib/billing/plans.ts's own `DEFAULT_FREE_PLAN_KEY`), counted
   * by `planKey` alone, regardless of `status`. Every real call site that
   * creates a FREE subscription (createFreePlanSubscription,
   * src/lib/billing/provisioning.ts) always stamps `status: "ACTIVE"` and
   * no live code path ever transitions a FREE subscription away from that
   * — Free is never purchased, never cancelled, never suspended through
   * any existing flow — so filtering by status as well would be
   * redundant today. Counting by `planKey` alone (not status) is the
   * deliberately more conservative choice: it keeps reporting an
   * organization as "Free" even if some future, as-yet-nonexistent flow
   * ever left a FREE subscription in a different status, rather than
   * silently dropping it from this count the moment that happened.
   *
   * Distinct from, and deliberately NOT subtracted from, `activeTrials`
   * or `activeSubscriptions` above: a FREE organization's own Subscription
   * row has `status: "ACTIVE"` (never `"TRIALING"`), so it was already
   * excluded from `activeTrials` before this field existed, and it has
   * always been included in `activeSubscriptions`'s plain
   * `status: "ACTIVE"` count — unchanged here, since that metric's own
   * existing definition (every ACTIVE subscription, LEGACY/backfilled
   * rows included, keeping its original and nothing-new-added behavior)
   * is untouched by this field. These KPIs are independent counts, not a
   * mutually-exclusive partition — the same relationship every other
   * pair on this dashboard (e.g. "Organizations" and "Active trials")
   * already has.
   */
  freeOrganizations: number;
  staffUsers: number;
  portalUsers: number;
  clients: number;
  projects: number;
  tasks: number;
};

export type PlatformDashboardRegistrations = {
  today: number;
  last7Days: number;
};

export type NewestOrganization = {
  id: string;
  name: string;
  createdAt: Date;
};

export type PlatformDashboardData = {
  kpis: PlatformDashboardKpis;
  registrations: PlatformDashboardRegistrations;
  newestOrganizations: NewestOrganization[];
};

const NEWEST_ORGANIZATIONS_TAKE = 10;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * UTC calendar-day boundary — a platform-wide metric has no single
 * "local" timezone to anchor to (tenants span every timezone), so UTC is
 * the one unambiguous choice, matching how every other server-computed
 * timestamp in this app is already UTC.
 */
export function startOfUtcDay(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/**
 * Classifies each TRIALING subscription via computeAccessMode() — the
 * exact same pure function billing enforcement already uses — rather than
 * reimplementing the trialEndsAt boundary as a second, parallel
 * inequality that could quietly drift from it. This is the one KPI too
 * small to express as a single Prisma count(): computeAccessMode takes a
 * whole subscription's state, so classifying "active vs. expired" means
 * loading the (today: tiny) set of TRIALING rows and running it per row.
 */
export function countActiveAndExpiredTrials(
  trialingSubscriptions: SubscriptionStateInput[],
  now: Date,
): { active: number; expired: number } {
  let active = 0;
  for (const subscription of trialingSubscriptions) {
    if (computeAccessMode(subscription, now) === "FULL_ACCESS") {
      active += 1;
    }
  }
  return { active, expired: trialingSubscriptions.length - active };
}

/**
 * Platform Admin consistency fix. countActiveAndExpiredTrials() above
 * stays exactly what it already was — the raw, calendar-only split, so
 * its own existing tests keep passing unchanged and still prove that
 * boundary logic in isolation. This function decides what's actually
 * true to *display* as "how many organizations are currently trialing":
 *
 * 1. `freeBetaMode` genuinely on: both `active`/`expired` report 0,
 *    unconditional on whether any specific row's own AccessMode ever
 *    changed (an unexpired trial was already FULL_ACCESS before Free
 *    Beta Mode existed) — the product itself isn't offering a trial to
 *    anyone right now, so there is no honest "Active trials" count to
 *    show at all. Where those organizations went is `freeBetaOrganizations`
 *    below, not a field here — this function only ever reports on the
 *    trial-specific KPIs, never redefines what they mean.
 * 2. `freeBetaMode` off but `expiredOverridden` (the narrower, non-free-
 *    beta override): only the raw-expired subset is rescued into
 *    `active` — an unexpired trial is genuinely unaffected, so it
 *    correctly stays in `active` either way.
 */
export function applyEffectiveTrialCounts(
  raw: { active: number; expired: number },
  { freeBetaMode, expiredOverridden }: { freeBetaMode: boolean; expiredOverridden: boolean },
): { active: number; expired: number } {
  if (freeBetaMode) {
    return { active: 0, expired: 0 };
  }
  if (expiredOverridden) {
    return { active: raw.active + raw.expired, expired: 0 };
  }
  return raw;
}

/**
 * Sale-Ready Phase C, PR2. Every field is a deliberately unscoped,
 * cross-organization read — see src/lib/platform-admin/authorization.ts
 * for why that's the entire point of this module, and
 * check-platform-admin-security.mjs for the check that keeps it that way.
 * One Promise.all for every real database read, same shape as
 * (dashboard)/dashboard/query.ts's own getDashboardAnalytics — preceded
 * only by the zero-IO override resolution freeBetaOrganizations needs
 * to build its own WHERE clause before that Promise.all can even be
 * constructed (see that field's own doc comment).
 *
 * PLATFORM_ADMIN_EXECUTION_AUTHORIZATION_AUDIT correction: requirePlatformAdmin()
 * as the first awaited operation — see organization-detail.ts's own
 * getOrganizationDetail() doc comment for why the layout's own call alone
 * doesn't stop this function's platform-wide aggregate queries from
 * executing.
 */
export async function getPlatformDashboardData(now: Date): Promise<PlatformDashboardData> {
  await requirePlatformAdmin();

  const todayStart = startOfUtcDay(now);
  const sevenDaysAgo = new Date(now.getTime() - SEVEN_DAYS_MS);

  // Resolved first, separately — zero-IO (see provider-availability.ts's
  // own doc comment), so this adds no real latency — because
  // freeBetaOrganizations below needs it to build its own WHERE clause
  // before the main Promise.all can even be constructed. Same facts
  // listOrganizations()/getOrganizationEntitlements() already resolve
  // the same way, so this dashboard's KPIs can never disagree with what
  // the Organization Explorer or the app itself is enforcing.
  const overrides = {
    providerConfigured: (await getBillingProviderAvailability()).configured,
    freeBetaMode: isFreeBetaModeEnabled(),
  };

  const [
    organizations,
    trialingSubscriptions,
    activeSubscriptions,
    freeOrganizations,
    freeBetaOrganizations,
    staffUsers,
    portalUsers,
    clients,
    projects,
    tasks,
    registrationsToday,
    registrationsLast7Days,
    newestOrganizations,
  ] = await Promise.all([
    prisma.organization.count(),
    prisma.subscription.findMany({
      where: { status: "TRIALING" },
      select: { status: true, trialEndsAt: true, currentPeriodEnd: true, gracePeriodEndsAt: true },
    }),
    prisma.subscription.count({ where: { status: "ACTIVE" } }),
    prisma.subscription.count({ where: { planKey: DEFAULT_FREE_PLAN_KEY } }),
    // The exact same filter the list page's own "Free Beta" status
    // option applies (buildOrganizationWhere, organizations.ts) — see
    // this field's own doc comment above for why.
    prisma.organization.count({ where: buildOrganizationWhere({ q: "", status: "FREE_BETA" }, now, overrides) }),
    prisma.user.count(),
    prisma.portalUser.count(),
    prisma.client.count(),
    prisma.project.count(),
    prisma.task.count(),
    prisma.organization.count({ where: { createdAt: { gte: todayStart } } }),
    prisma.organization.count({ where: { createdAt: { gte: sevenDaysAgo } } }),
    prisma.organization.findMany({
      orderBy: { createdAt: "desc" },
      take: NEWEST_ORGANIZATIONS_TAKE,
      select: { id: true, name: true, createdAt: true },
    }),
  ]);

  const rawTrialCounts = countActiveAndExpiredTrials(trialingSubscriptions, now);
  const expiredOverridden = isAccessOverrideActive({ isTrialingStatus: true, ...overrides });
  const { active: activeTrials, expired: expiredTrials } = applyEffectiveTrialCounts(rawTrialCounts, {
    freeBetaMode: overrides.freeBetaMode,
    expiredOverridden,
  });

  return {
    kpis: {
      organizations,
      activeTrials,
      expiredTrials,
      freeBetaOrganizations,
      activeSubscriptions,
      freeOrganizations,
      staffUsers,
      portalUsers,
      clients,
      projects,
      tasks,
    },
    registrations: { today: registrationsToday, last7Days: registrationsLast7Days },
    newestOrganizations,
  };
}
