import { requirePlatformAdmin } from "@/lib/platform-admin/authorization";
import {
  computeFailureMonitoringCounts,
  type FailureMonitoringSummary as FailureMonitoringSummaryType,
  type WebhookFailureBucket as WebhookFailureBucketType,
  type InvoiceEmailFailureBucket as InvoiceEmailFailureBucketType,
} from "@/lib/observability/failure-monitoring";

// Local type aliases, not a re-export (`export { ... } from "..."` is
// flagged as an unverifiable construct by
// check-platform-admin-security.mjs's own scan of this directory, even
// when type-only — a plain `export type X = Y` type-alias declaration
// is a different AST node kind, explicitly outside that check's scope).
// Existing callers (the observability page, its tests) keep importing
// these three names from this exact path unchanged.
export type FailureMonitoringSummary = FailureMonitoringSummaryType;
export type WebhookFailureBucket = WebhookFailureBucketType;
export type InvoiceEmailFailureBucket = InvoiceEmailFailureBucketType;

/**
 * §9 of docs/production-observability-runbook.md — the Platform Admin
 * aggregate page the manual runbook's own §9 named as the correct
 * eventual surface. The actual aggregate logic lives in
 * `src/lib/observability/failure-monitoring.ts`'s
 * `computeFailureMonitoringCounts()` — kept outside this directory so
 * it can be reused cleanly by this module's own `getFailureMonitoringSummary()`
 * below AND by `src/lib/platform-admin/queries/failure-alert-status.ts`'s
 * `getFailureAlertStatus()` (the Platform Admin header's own failure
 * indicator), without either re-deriving the same aggregate logic. Each
 * caller guards itself independently, the same way, below.
 *
 * `getFailureMonitoringSummary()` below is this module's own
 * Platform-Admin-gated entry point — same enforcement convention as
 * every other Platform Admin query (organizations.ts,
 * organization-detail.ts, platform-dashboard.ts): `requirePlatformAdmin()`
 * is called both in `(platform-admin)/layout.tsx` AND, as the literal
 * first awaited operation here, before `computeFailureMonitoringCounts()`
 * — PLATFORM_ADMIN_EXECUTION_AUTHORIZATION_AUDIT found that the layout
 * call alone does not stop a child Server Component's own data fetching
 * from executing (Next.js renders layouts and pages in parallel by
 * default; see authorization.ts's own doc comment for the installed-docs
 * citations and the deterministic reproduction) — a rejected/
 * unauthenticated caller triggers zero Prisma calls (see
 * `execution-authorization.test.ts`'s own assertions on this exact
 * function). `requirePlatformAdmin()` is cache()-memoized, so calling it
 * again here is not a second real check per request.
 */
export async function getFailureMonitoringSummary(now: Date = new Date()): Promise<FailureMonitoringSummary> {
  await requirePlatformAdmin();
  return computeFailureMonitoringCounts(now);
}
