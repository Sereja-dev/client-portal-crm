import { requirePlatformAdmin } from "@/lib/platform-admin/authorization";
import { computeFailureMonitoringCounts } from "@/lib/observability/failure-monitoring";

/**
 * In-app Platform Admin nav indicator's own data source — a thin,
 * display-oriented reduction of `computeFailureMonitoringCounts()`
 * (src/lib/observability/failure-monitoring.ts), scoped deliberately to
 * only billing webhook and invoice-email failures, not PDF archive
 * reconciliation: that already has its own daily automated
 * reconciliation job and its own section on the Observability page, and
 * mixing it into a header-level badge would blur what the badge is
 * actually for. `checked: false` means the check itself failed — never
 * conflated with `checked: true, hasFailures: false` ("checked, and
 * clear"). The caller must never render "all clear" for `checked:
 * false`.
 *
 * `generatedAt` is returned as an ISO string, not a Date — this crosses
 * into a Client Component as a prop, and a Date instance does not
 * survive the Server→Client serialization boundary as itself (it
 * becomes a plain object), which is exactly the kind of beginner
 * boundary bug this file avoids by deciding its own public shape
 * up front.
 */
export type FailureAlertStatus =
  | {
      checked: true;
      hasFailures: boolean;
      webhookFailureCount: number;
      invoiceEmailFailureCount: number;
      generatedAt: string;
    }
  | { checked: false };

export async function getFailureAlertStatus(): Promise<FailureAlertStatus> {
  await requirePlatformAdmin();
  try {
    const summary = await computeFailureMonitoringCounts();
    const webhookFailureCount =
      summary.webhookFailuresByCode.reduce((sum, bucket) => sum + bucket.count, 0) + summary.webhookStalePendingCount;
    const invoiceEmailFailureCount =
      summary.invoiceEmailFailuresByStatusAndReason.reduce((sum, bucket) => sum + bucket.count, 0) +
      summary.invoiceEmailStalePendingCount;
    return {
      checked: true,
      hasFailures: webhookFailureCount > 0 || invoiceEmailFailureCount > 0,
      webhookFailureCount,
      invoiceEmailFailureCount,
      generatedAt: summary.generatedAt.toISOString(),
    };
  } catch (error) {
    // Server-side log only — never reaches the client, and the
    // underlying error is a generic Prisma/connection failure, never a
    // row (computeFailureMonitoringCounts never returns one).
    console.error(
      "[platform-admin] failure alert status check failed:",
      error instanceof Error ? error.message : error,
    );
    return { checked: false };
  }
}
