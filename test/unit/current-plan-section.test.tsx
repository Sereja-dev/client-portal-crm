import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { BillingPageViewModel } from "@/lib/billing/view-model";

// CurrentPlanSection -> ManageSubscriptionButton ("use client") imports
// manageSubscriptionAction from settings/billing/actions.ts ("use server"),
// whose own module graph reaches getBillingProviderAdapter
// (src/lib/billing/provider/provider.ts), which imports the real
// "server-only" marker package. That marker throws unless resolved under
// Next's own "react-server" condition — a guard this plain unit test
// process doesn't provide. Neutralizing the marker here doesn't touch any
// real provider/action logic — same pattern test/unit/billing-view-model.test.ts
// and test/unit/cron-auth.test.ts already establish for the identical issue.
vi.mock("server-only", () => ({}));

// useToast() throws outside a real <ToastProvider>, which this static
// render never mounts (and never needs to — showToast is only ever called
// from ManageSubscriptionButton's own click handler, never during the
// initial render these tests exercise). Same pattern as
// test/unit/contract-archive-restore-action.test.tsx.
vi.mock("@/components/toast/toast-provider", () => ({ useToast: () => ({ showToast: () => {} }) }));

const { CurrentPlanSection } = await import("@/components/billing/current-plan-section");

const PROVIDER_CONFIGURED = {
  configured: true,
  provider: "PADDLE" as const,
  checkoutAvailable: true,
  portalAvailable: true,
};

const PROVIDER_UNCONFIGURED = {
  configured: false,
  provider: "PADDLE" as const,
  checkoutAvailable: false,
  portalAvailable: false,
};

function buildViewModel(overrides: {
  canManageSubscription: boolean;
  providerConfigured: boolean;
  freeBetaMode?: boolean;
  trialEndsAt?: Date | null;
  trialExpired?: boolean;
  trialDaysRemaining?: number | null;
  statusLabel?: BillingPageViewModel["statusLabel"];
  currentPeriodEnd?: Date | null;
  cancelAtPeriodEnd?: boolean;
  gracePeriodEndsAt?: Date | null;
}): BillingPageViewModel {
  return {
    currentPlanKey: "PRO",
    currentPlanName: overrides.freeBetaMode ? "Aqenra Free Beta" : "Pro",
    statusLabel: overrides.statusLabel ?? "ACTIVE",
    statusTone: "success",
    statusNotice: { id: "status", tone: "success", message: "Your subscription is active." },
    accessMode: "FULL_ACCESS",
    accessModeBanner: null,
    isLegacy: false,

    trialEndsAt: overrides.trialEndsAt ?? null,
    trialDaysRemaining: overrides.trialDaysRemaining ?? null,
    trialApproachingEnd: false,
    trialExpired: overrides.trialExpired ?? false,

    currentPeriodEnd: overrides.currentPeriodEnd ?? null,
    cancelAtPeriodEnd: overrides.cancelAtPeriodEnd ?? false,
    gracePeriodEndsAt: overrides.gracePeriodEndsAt ?? null,

    usageRows: [],
    availablePlans: [],
    permissions: {
      role: overrides.canManageSubscription ? "OWNER" : "MEMBER",
      canManagePlan: overrides.canManageSubscription,
      canManageSubscription: overrides.canManageSubscription,
    },

    freeBetaMode: overrides.freeBetaMode ?? false,
    providerConfigured: false,
    providerAvailability: overrides.providerConfigured ? PROVIDER_CONFIGURED : PROVIDER_UNCONFIGURED,
  };
}

/**
 * Billing provider-unavailable UI remediation (Defect 2 — Manage
 * subscription). manageSubscriptionAction already fails closed with
 * "Billing provider is not configured." when no real adapter is active —
 * these prove the real, actionable ManageSubscriptionButton is never
 * mounted in that state, so it never becomes a dead end that can only
 * reach that refusal, while the pre-existing non-owner fallback (a wholly
 * separate, unrelated reason) keeps taking precedence exactly as before.
 */
describe("CurrentPlanSection — Manage subscription availability", () => {
  it("OWNER + provider unconfigured: renders a disabled fallback with the provider-unconfigured explanation, not the real button", () => {
    const html = renderToStaticMarkup(
      <CurrentPlanSection data={buildViewModel({ canManageSubscription: true, providerConfigured: false })} />,
    );
    expect(html).toContain("Billing provider is not configured.");
    expect(html).not.toContain("Only the organization owner can manage billing.");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>\s*Manage subscription\s*<\/button>/);
  });

  it("OWNER + provider configured: mounts the real ManageSubscriptionButton, not the provider-unconfigured fallback", () => {
    const html = renderToStaticMarkup(
      <CurrentPlanSection data={buildViewModel({ canManageSubscription: true, providerConfigured: true })} />,
    );
    expect(html).not.toContain("Billing provider is not configured.");
    expect(html).not.toContain("Only the organization owner can manage billing.");
    expect(html).toContain("Manage subscription");
    // The real ManageSubscriptionButton never carries a static disabled
    // attribute (only isPending disables it, which is false pre-click).
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>\s*Manage subscription\s*<\/button>/);
  });

  it("non-owner + provider configured: existing non-owner fallback and reason render exactly as before", () => {
    const html = renderToStaticMarkup(
      <CurrentPlanSection data={buildViewModel({ canManageSubscription: false, providerConfigured: true })} />,
    );
    expect(html).toContain("Only the organization owner can manage billing.");
    expect(html).not.toContain("Billing provider is not configured.");
  });

  it("non-owner + provider unconfigured: the owner-only reason still takes precedence, never replaced by the provider-unconfigured copy", () => {
    const html = renderToStaticMarkup(
      <CurrentPlanSection data={buildViewModel({ canManageSubscription: false, providerConfigured: false })} />,
    );
    expect(html).toContain("Only the organization owner can manage billing.");
    expect(html).not.toContain("Billing provider is not configured.");
  });

  /**
   * Free Public Beta fix (customer-facing Billing cleanup). freeBetaMode
   * is checked AHEAD of every other branch in the component, including
   * providerConfigured AND the non-owner fallback — proven here by
   * configuring a real provider while freeBetaMode is also true,
   * confirming the beta copy still wins (the explicit "must remain true
   * even if Paddle credentials are configured later for internal
   * testing" requirement). No role, owner or not, sees a
   * subscription-management button during the beta — there is nothing
   * for anyone to manage, so a disabled button implying otherwise would
   * be misleading regardless of who is looking at it.
   */
  it("K/L: OWNER + beta enabled, even with a configured provider: renders the free-beta copy with no button at all, never the real ManageSubscriptionButton, the provider-unconfigured copy, or the owner-only copy", () => {
    const html = renderToStaticMarkup(
      <CurrentPlanSection
        data={buildViewModel({ canManageSubscription: true, providerConfigured: true, freeBetaMode: true })}
      />,
    );
    expect(html).toContain("Paid plans aren&#x27;t available during the free beta.");
    expect(html).not.toContain("Billing provider is not configured.");
    expect(html).not.toContain("Only the organization owner can manage billing.");
    expect(html).not.toMatch(/<button/);
  });

  it("K/L: OWNER + beta enabled, provider unconfigured: same free-beta copy, no button, not the provider-unconfigured copy", () => {
    const html = renderToStaticMarkup(
      <CurrentPlanSection
        data={buildViewModel({ canManageSubscription: true, providerConfigured: false, freeBetaMode: true })}
      />,
    );
    expect(html).toContain("Paid plans aren&#x27;t available during the free beta.");
    expect(html).not.toContain("Billing provider is not configured.");
    expect(html).not.toMatch(/<button/);
  });

  it("non-owner + beta enabled: the free-beta copy takes precedence over the owner-only reason, and no button renders for anyone", () => {
    const html = renderToStaticMarkup(
      <CurrentPlanSection
        data={buildViewModel({ canManageSubscription: false, providerConfigured: true, freeBetaMode: true })}
      />,
    );
    expect(html).toContain("Paid plans aren&#x27;t available during the free beta.");
    expect(html).not.toContain("Only the organization owner can manage billing.");
    expect(html).not.toMatch(/<button/);
  });
});

/**
 * Free Public Beta fix (customer-facing Billing cleanup). The status
 * badge (StatusBadge, rendering e.g. "Trialing"/"Active"/the raw
 * subscriptionStatus) is the one other place besides the Manage
 * subscription button where an internal, pre-beta subscription concept
 * could still leak into a beta customer's view, right next to the
 * "Aqenra Free Beta" heading that already names the effective state.
 */
describe("CurrentPlanSection — status badge visibility", () => {
  it("beta enabled: the status badge never renders, regardless of the underlying subscriptionStatus", () => {
    const html = renderToStaticMarkup(
      <CurrentPlanSection
        data={buildViewModel({ canManageSubscription: true, providerConfigured: false, freeBetaMode: true })}
      />,
    );
    expect(html).not.toMatch(/Trialing|Active|Legacy|Past Due|Canceled|Incomplete|Unpaid/);
  });

  it("beta disabled: the status badge renders exactly as before", () => {
    const html = renderToStaticMarkup(
      <CurrentPlanSection
        data={buildViewModel({ canManageSubscription: true, providerConfigured: true, freeBetaMode: false })}
      />,
    );
    expect(html).toMatch(/Active/);
  });
});

/**
 * Free Public Beta, Slice 1. The "Trial ends on..." <dl> row is the one
 * other place (besides statusNotice, covered in billing-view-model.test.ts)
 * that would otherwise surface a trial countdown directly in this
 * component.
 */
describe("CurrentPlanSection — trial countdown row and Free Beta heading", () => {
  it("J: beta enabled — the 'Trial ends on...' row never renders, even for a non-expired trial", () => {
    const html = renderToStaticMarkup(
      <CurrentPlanSection
        data={buildViewModel({
          canManageSubscription: true,
          providerConfigured: false,
          freeBetaMode: true,
          trialEndsAt: new Date("2026-07-01T00:00:00.000Z"),
          trialExpired: false,
          trialDaysRemaining: 5,
        })}
      />,
    );
    expect(html).not.toMatch(/trial ends/i);
  });

  it("beta disabled — the 'Trial ends on...' row renders exactly as before for a non-expired trial", () => {
    const html = renderToStaticMarkup(
      <CurrentPlanSection
        data={buildViewModel({
          canManageSubscription: true,
          providerConfigured: false,
          freeBetaMode: false,
          trialEndsAt: new Date("2026-07-01T00:00:00.000Z"),
          trialExpired: false,
          trialDaysRemaining: 5,
        })}
      />,
    );
    expect(html).toMatch(/trial ends/i);
  });

  it("beta enabled — the page heading reads 'Aqenra Free Beta', not the underlying plan name", () => {
    const html = renderToStaticMarkup(
      <CurrentPlanSection data={buildViewModel({ canManageSubscription: true, providerConfigured: false, freeBetaMode: true })} />,
    );
    expect(html).toContain("Aqenra Free Beta");
  });
});

/**
 * Free Public Beta fix (customer-facing Billing cleanup), follow-up.
 * currentPeriodEnd/cancelAtPeriodEnd/gracePeriodEndsAt are all real,
 * underlying subscription data, independent of freeBetaMode — unlike
 * the trial-countdown row above, these three had no freeBetaMode check
 * at all before this fix, and could render for an internally-sandboxed
 * test organization with real subscription data while the beta is
 * running. The whole <dl> is now gated once rather than per-row; these
 * tests prove that gate actually suppresses each row, not just that it
 * compiles.
 */
describe("CurrentPlanSection — subscription-end, renewal, and grace-period rows", () => {
  it("beta enabled — 'Your subscription will end on...' never renders, even with cancelAtPeriodEnd and currentPeriodEnd both set", () => {
    const html = renderToStaticMarkup(
      <CurrentPlanSection
        data={buildViewModel({
          canManageSubscription: true,
          providerConfigured: false,
          freeBetaMode: true,
          cancelAtPeriodEnd: true,
          currentPeriodEnd: new Date("2026-07-01T00:00:00.000Z"),
        })}
      />,
    );
    expect(html).not.toMatch(/subscription will end/i);
  });

  it("beta disabled — 'Your subscription will end on...' renders exactly as before", () => {
    const html = renderToStaticMarkup(
      <CurrentPlanSection
        data={buildViewModel({
          canManageSubscription: true,
          providerConfigured: false,
          freeBetaMode: false,
          cancelAtPeriodEnd: true,
          currentPeriodEnd: new Date("2026-07-01T00:00:00.000Z"),
        })}
      />,
    );
    expect(html).toMatch(/subscription will end/i);
  });

  it("beta enabled — 'Renews on...' never renders, even with an ACTIVE status and currentPeriodEnd set", () => {
    const html = renderToStaticMarkup(
      <CurrentPlanSection
        data={buildViewModel({
          canManageSubscription: true,
          providerConfigured: false,
          freeBetaMode: true,
          statusLabel: "ACTIVE",
          currentPeriodEnd: new Date("2026-07-01T00:00:00.000Z"),
        })}
      />,
    );
    expect(html).not.toMatch(/renews on/i);
  });

  it("beta disabled — 'Renews on...' renders exactly as before", () => {
    const html = renderToStaticMarkup(
      <CurrentPlanSection
        data={buildViewModel({
          canManageSubscription: true,
          providerConfigured: false,
          freeBetaMode: false,
          statusLabel: "ACTIVE",
          currentPeriodEnd: new Date("2026-07-01T00:00:00.000Z"),
        })}
      />,
    );
    expect(html).toMatch(/renews on/i);
  });

  it("beta enabled — 'Grace period ends on...' never renders, even with gracePeriodEndsAt set", () => {
    const html = renderToStaticMarkup(
      <CurrentPlanSection
        data={buildViewModel({
          canManageSubscription: true,
          providerConfigured: false,
          freeBetaMode: true,
          gracePeriodEndsAt: new Date("2026-07-01T00:00:00.000Z"),
        })}
      />,
    );
    expect(html).not.toMatch(/grace period ends/i);
  });

  it("beta disabled — 'Grace period ends on...' renders exactly as before", () => {
    const html = renderToStaticMarkup(
      <CurrentPlanSection
        data={buildViewModel({
          canManageSubscription: true,
          providerConfigured: false,
          freeBetaMode: false,
          gracePeriodEndsAt: new Date("2026-07-01T00:00:00.000Z"),
        })}
      />,
    );
    expect(html).toMatch(/grace period ends/i);
  });
});
