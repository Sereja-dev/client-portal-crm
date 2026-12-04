import type { SubscriptionStatus } from "@/generated/prisma/enums";

/**
 * Billing & Subscriptions Stage 2 (docs/billing-architecture.md §9/§13).
 * Pure, DB/IO-free — takes already-resolved subscription fields and the
 * caller's own `now`, returns a derived AccessMode. Never calls
 * `new Date()` internally (the caller always supplies `now`), the same
 * "caller supplies now" discipline this codebase already uses wherever a
 * pure function needs the current time (e.g. cleanupNotifications({ now })
 * in src/lib/notifications/jobs/cleanup-notifications.ts) — this is what
 * keeps every boundary-timestamp case in this module exactly reproducible
 * in tests.
 */

export type AccessMode = "FULL_ACCESS" | "LIMITED_WRITES" | "READ_ONLY";

export type SubscriptionStateInput = {
  status: SubscriptionStatus;
  trialEndsAt: Date;
  currentPeriodEnd: Date | null;
  gracePeriodEndsAt: Date | null;
};

/**
 * No Subscription row at all — an Organization that predates this stage
 * and has never been backfilled (see prisma/backfill-subscriptions.ts).
 * Always full access: merging this stage must never degrade an existing
 * production organization's access (docs/billing-architecture.md §9's own
 * "LEGACY/full access" requirement).
 */
export const LEGACY_ACCESS_MODE: AccessMode = "FULL_ACCESS";

/**
 * Stage 2 enforcement (src/lib/billing/enforcement.ts) only ever needs the
 * FULL_ACCESS vs. not-FULL_ACCESS distinction — new-resource creation is
 * blocked identically whether this returns LIMITED_WRITES or READ_ONLY
 * (see docs/billing-architecture.md §7's explicit rule: v1 only ever
 * blocks *new creation*, never makes existing data read-only, so there is
 * no enforcement point in this stage that would behave differently for
 * the two). The two values are still kept distinct here, not collapsed
 * into one boolean, because a later UI stage (docs/billing-architecture.md
 * §14) genuinely wants different messaging/urgency for "still has a
 * chance to recover" (LIMITED_WRITES — e.g. INCOMPLETE, mid-grace-period
 * would-be states) vs. "subscription has definitively ended" (READ_ONLY) —
 * computing the correct distinction now means no state-machine logic needs
 * to change once that UI exists.
 *
 * Every branch is grounded directly in docs/billing-architecture.md §13's
 * table; boundary timestamps are treated inclusively (`now` exactly equal
 * to a deadline still counts as "not yet expired") — see the state-machine
 * unit tests for the exact boundary cases this decision covers.
 */
export function computeAccessMode(input: SubscriptionStateInput, now: Date): AccessMode {
  const { status, trialEndsAt, currentPeriodEnd, gracePeriodEndsAt } = input;

  switch (status) {
    case "TRIALING":
      // Trial expired, never converted — docs/billing-architecture.md §9:
      // "read access continues, new-resource creation is blocked," the
      // same outcome CANCELED-after-period-end and UNPAID already produce.
      return now.getTime() <= trialEndsAt.getTime() ? "FULL_ACCESS" : "READ_ONLY";

    case "ACTIVE":
      return "FULL_ACCESS";

    case "PAST_DUE":
      // docs/billing-architecture.md §3/§13: full access continues,
      // unchanged, for the entire grace window — a single failed payment
      // attempt never degrades access immediately. No gracePeriodEndsAt
      // set at all (shouldn't happen once a real webhook handler exists,
      // Stage 4+) is treated as "grace already over," the conservative
      // (non-punitive-by-omission but also non-indefinite) default.
      if (gracePeriodEndsAt && now.getTime() <= gracePeriodEndsAt.getTime()) {
        return "FULL_ACCESS";
      }
      return "READ_ONLY";

    case "CANCELED":
      // cancelAtPeriodEnd semantics: a canceled subscription still grants
      // full access through whatever period was already paid for.
      if (currentPeriodEnd && now.getTime() <= currentPeriodEnd.getTime()) {
        return "FULL_ACCESS";
      }
      return "READ_ONLY";

    case "UNPAID":
      // The grace period (PAST_DUE) has already lapsed by the time a
      // subscription reaches UNPAID — no further grace to check here.
      return "READ_ONLY";

    case "INCOMPLETE":
      // No real checkout exists in this stage (no provider is connected),
      // so nothing in Stage 2 ever actually produces this status — kept
      // only so this switch stays exhaustive against the full
      // SubscriptionStatus enum. "Payment not yet confirmed" is not a
      // failure, so this resolves to the less punitive of the two options
      // docs/billing-architecture.md §9 offers, matching the design doc's
      // overall non-punitive default.
      return "LIMITED_WRITES";

    default: {
      const exhaustive: never = status;
      throw new Error(`Unhandled SubscriptionStatus: ${String(exhaustive)}`);
    }
  }
}

/**
 * Platform Admin / Free Public Beta consistency fix. The one override
 * point for "is computeAccessMode()'s raw, calendar-only result actually
 * enforced right now" — extracted out of buildOrganizationEntitlements
 * (src/lib/billing/entitlements.ts), which is still this function's only
 * production caller, so that the Platform Admin Organization Explorer
 * (organizations.ts), its detail page (organization-detail.ts), and the
 * dashboard (platform-dashboard.ts) can apply the exact same override
 * when deciding what to *display*, rather than independently showing raw
 * calendar truth next to an "Access mode" field that already reflects
 * this override — the literal, confirmed inconsistency this fix closes
 * (an org correctly enforced as FULL_ACCESS was shown as lifecycle
 * "Expired" / access mode "Read Only" on the exact same Platform Admin
 * page). Pure — same "caller supplies now, resolves providerConfigured/
 * freeBetaMode once" discipline as everywhere else in this module.
 *
 * Two independent overrides, deliberately not merged into one flag:
 *
 * 1. `freeBetaMode` — unconditional on `subscriptionStatus`: forces
 *    FULL_ACCESS regardless of what the raw status/calendar say (see
 *    free-beta-mode.ts's own doc comment for why this must never depend
 *    on provider configuration either).
 * 2. The narrower provider-unconfigured override — only ever rescues a
 *    calendar-expired TRIALING subscription (`subscriptionStatus ===
 *    "TRIALING" && rawAccessMode === "READ_ONLY"`), never SUSPENDED/
 *    CANCELED/UNPAID: those states cannot exist today without a real,
 *    signature-verified provider webhook having created them, so there is
 *    no "no way to have ever avoided this" trap for them to begin with
 *    (see entitlements.ts's own original doc comment on this exact
 *    branch, preserved verbatim below).
 */
export function resolveEffectiveAccessMode({
  rawAccessMode,
  subscriptionStatus,
  providerConfigured,
  freeBetaMode,
}: {
  rawAccessMode: AccessMode;
  /** `null` for a legacy organization (no Subscription row) — rawAccessMode is already LEGACY_ACCESS_MODE (FULL_ACCESS) in that case, so neither override below can ever apply anyway. */
  subscriptionStatus: SubscriptionStatus | null;
  providerConfigured: boolean;
  freeBetaMode: boolean;
}): AccessMode {
  if (freeBetaMode) return "FULL_ACCESS";
  if (
    isAccessOverrideActive({ isTrialingStatus: subscriptionStatus === "TRIALING", providerConfigured, freeBetaMode }) &&
    rawAccessMode === "READ_ONLY"
  ) {
    return "FULL_ACCESS";
  }
  return rawAccessMode;
}

/**
 * Whether either override currently reaches a status, given only
 * whether that status is TRIALING — exported so every caller that needs
 * to know *which* raw buckets are reachable, without also having a
 * concrete rawAccessMode/currentAccessMode to pass through
 * resolveEffectiveAccessMode itself, shares this exact same reachability
 * rule instead of re-deriving it (Platform Admin's organizations.ts own
 * resolveOverriddenLifecycleBuckets, and platform-dashboard.ts's own
 * trial-count correction, both call this rather than re-testing
 * `freeBetaMode || !providerConfigured` themselves). Takes a plain
 * boolean rather than a SubscriptionStatus — the narrower override's
 * only ever cares about TRIALING vs. not, and a caller with no concrete
 * status at all (platform-dashboard.ts already knows every row it's
 * asking about is TRIALING, it just loaded them with that filter) should
 * never need to invent a placeholder status value to ask the "not
 * TRIALING" question.
 */
export function isAccessOverrideActive({
  isTrialingStatus,
  providerConfigured,
  freeBetaMode,
}: {
  isTrialingStatus: boolean;
  providerConfigured: boolean;
  freeBetaMode: boolean;
}): boolean {
  if (freeBetaMode) return true;
  return !providerConfigured && isTrialingStatus;
}
