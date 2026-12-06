import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { CARD_SURFACE_CLASSES } from "@/components/ui/surface";
import type { BillingPageViewModel } from "@/lib/billing/view-model";
import { NoticeBanner } from "./notice-banner";
import { ManageSubscriptionButton } from "./manage-subscription-button";

export function CurrentPlanSection({ data }: { data: BillingPageViewModel }) {
  return (
    <section aria-labelledby="billing-current-plan-heading" className={`p-5 ${CARD_SURFACE_CLASSES}`}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 id="billing-current-plan-heading" className="text-text-primary text-base font-semibold">
            {data.currentPlanName}
          </h2>
          {!data.freeBetaMode && (
            <div className="mt-1.5">
              <StatusBadge status={data.statusLabel} />
            </div>
          )}
        </div>

        {data.freeBetaMode ? (
          // Free Public Beta, Slice 1 — checked ahead of every other
          // branch below, including the non-owner fallback: during the
          // beta there is no subscription to manage at all (no paid plan
          // is available to anyone, owner or not), so no button-shaped
          // element is rendered here in any role. This is deliberately
          // not the same treatment as the non-owner fallback further
          // down, whose "only the owner can manage" copy would be
          // misleading here — it implies a working control exists for
          // someone, which during the beta is never true for any role.
          // manageSubscriptionAction independently fails closed for this
          // case too (see that action's own freeBetaMode check) — this is
          // UI presentation, not the only defense. Must stay true even if
          // Paddle is configured later for internal sandbox testing while
          // the beta is still running.
          <div className="text-right">
            <p className="text-text-muted text-xs">Paid plans aren&apos;t available during the free beta.</p>
          </div>
        ) : !data.permissions.canManageSubscription ? (
          <div className="text-right">
            <Button type="button" variant="secondary" disabled aria-disabled="true">
              Manage subscription
            </Button>
            <p className="text-text-muted mt-1 text-xs">Only the organization owner can manage billing.</p>
          </div>
        ) : !data.providerAvailability.configured ? (
          // Billing provider-unavailable UI remediation: manageSubscriptionAction
          // already fails closed here ("Billing provider is not configured.",
          // src/app/(dashboard)/settings/billing/actions.ts) — the real button
          // must not stay clickable only to dead-end there. The string below is
          // reused verbatim from that action's own copy, kept as a plain literal
          // rather than imported from it: that module is "use server", and every
          // one of its exports must be an async Server Action, so it has no
          // constant this client component could import without an
          // architecturally inappropriate server/client boundary violation.
          <div className="text-right">
            <Button type="button" variant="secondary" disabled aria-disabled="true">
              Manage subscription
            </Button>
            <p className="text-text-muted mt-1 text-xs">Billing provider is not configured.</p>
          </div>
        ) : (
          <ManageSubscriptionButton />
        )}
      </div>

      <div className="mt-4">
        <NoticeBanner notice={data.statusNotice} />
      </div>

      {/*
        Free Public Beta fix (customer-facing Billing cleanup): every row
        in this list is driven directly by raw, real subscription data
        (currentPeriodEnd/cancelAtPeriodEnd/gracePeriodEndsAt,
        statusLabel), independent of freeBetaMode — only the Trial-ends
        row had its own freeBetaMode check; the other three (subscription
        end, renewal, grace period) had none, and could render real
        billing detail next to the "Aqenra Free Beta" heading for an
        internally-sandboxed test organization with real subscription
        data while the beta is running (the same scenario this
        component's other freeBetaMode checks already explicitly guard
        against). Gating the whole list once, rather than adding a fourth
        one-off check, is deliberate: none of these rows has any
        legitimate reason to render during the beta, and a single outer
        gate means a future row added here can't silently reintroduce
        this same gap.
      */}
      {!data.freeBetaMode && (
        <dl className="text-text-secondary mt-4 space-y-1 text-sm">
          {data.trialEndsAt && !data.trialExpired && (
            <div>
              <dt className="sr-only">Trial ends</dt>
              <dd>
                Trial ends on {data.trialEndsAt.toLocaleDateString()}
                {data.trialDaysRemaining !== null &&
                  ` (${data.trialDaysRemaining} ${data.trialDaysRemaining === 1 ? "day" : "days"} remaining)`}
                .
              </dd>
            </div>
          )}

          {data.cancelAtPeriodEnd && data.currentPeriodEnd && (
            <div>
              <dt className="sr-only">Subscription ends</dt>
              <dd>Your subscription will end on {data.currentPeriodEnd.toLocaleDateString()}.</dd>
            </div>
          )}

          {!data.cancelAtPeriodEnd && data.currentPeriodEnd && data.statusLabel === "ACTIVE" && (
            <div>
              <dt className="sr-only">Renews</dt>
              <dd>Renews on {data.currentPeriodEnd.toLocaleDateString()}.</dd>
            </div>
          )}

          {data.gracePeriodEndsAt && (
            <div>
              <dt className="sr-only">Grace period ends</dt>
              <dd>Grace period ends on {data.gracePeriodEndsAt.toLocaleDateString()}.</dd>
            </div>
          )}
        </dl>
      )}
    </section>
  );
}
