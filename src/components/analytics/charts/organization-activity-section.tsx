import type { ChartSeries } from "@/lib/analytics/types";
import { GrowthLineChart } from "./growth-line-chart";
import { CARD_SURFACE_CLASSES } from "@/components/ui/surface";

/**
 * Analytics Stage 3 ("Organization activity: Activity events"). Originally
 * two signals in one section — Activity events, and a duplicate
 * Onboarding progress bar reusing src/components/onboarding/onboarding-
 * progress-bar.tsx. The Onboarding progress bar here measured a different,
 * older 11-step technical checklist (src/lib/onboarding/progress.ts's
 * legacy engine, still backing Platform Admin's own organization detail
 * view) than the Dashboard's own onboarding card (src/components/
 * onboarding/onboarding-card.tsx, the newer curated 5-step
 * visible-progress.ts) — two different numbers for what customers read as
 * the same concept. Removed from this customer-facing page for that
 * reason: the Dashboard's own card remains the single place a customer
 * sees onboarding progress; this section's own onboarding-specific data
 * fetch (queries/onboarding-metrics.ts, the OnboardingMetrics type) was
 * removed with it, since nothing else in the app consumed either. The
 * shared onboarding engine (progress.ts) and the OnboardingProgressBar
 * component itself are untouched — the latter's only remaining consumer
 * is the Dashboard's own OnboardingCard; the legacy engine still also
 * backs Platform Admin's own organization detail view, as noted above.
 *
 * A second signal — an aggregate count of processed billing webhook
 * events — was removed earlier for the same "not a customer's business"
 * reason. Activity events now renders alone.
 */
export function OrganizationActivitySection({
  activityEventsSeries,
}: {
  activityEventsSeries: ChartSeries;
}) {
  return (
    <section aria-labelledby="analytics-org-activity-heading" className={`p-5 ${CARD_SURFACE_CLASSES}`}>
      <h2 id="analytics-org-activity-heading" className="text-text-primary text-base font-semibold">
        Organization activity
      </h2>

      <div className="mt-4">
        <p className="text-text-primary text-sm font-medium">Activity events</p>
        <div className="mt-2">
          <GrowthLineChart label="Activity events" series={activityEventsSeries} />
        </div>
      </div>
    </section>
  );
}
