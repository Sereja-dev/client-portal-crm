import { NextResponse } from "next/server";
import { requireCronAuth } from "@/lib/cron/auth";
import { checkRateLimit, CRON_JOB_LIMIT } from "@/lib/rate-limit";
import { sendEmailViaResend } from "@/lib/email/resend-client";
import { computeFailureMonitoringCounts, type FailureMonitoringSummary } from "@/lib/observability/failure-monitoring";

// Never statically cached/optimized — this must actually run every time
// Vercel Cron (or a manual authorized call) hits it.
export const dynamic = "force-dynamic";

// docs/production-observability-runbook.md §10: "No push alerting still
// exists. Both this runbook and §9's page are pull-based — a failure is
// only discovered the next time someone runs the manual check or opens
// the page." This route closes that specific gap for the one part of it
// that needs no new credential and no Production mutation: it reuses
// the exact same aggregate counts §9's page already computes
// (`computeFailureMonitoringCounts()` in src/lib/observability/
// failure-monitoring.ts — deliberately outside src/lib/platform-admin/,
// see that module's own header comment for why) and emails
// PLATFORM_ADMIN_EMAILS only
// when at least one count is non-zero. Never sends anything row-level —
// only the same bounded, closed-enum aggregate counts the Platform Admin
// page already shows (no recipientEmail/invoiceId/providerEventId/
// organizationId/row id, matching the runbook's own §5 policy exactly).
//
// Prerequisites this route depends on: INVITATION_FROM_EMAIL and
// PLATFORM_ADMIN_EMAILS already exist for other purposes and are reused
// as-is; no new credential is required. Whether RESEND_API_KEY is itself
// ready for Production sending (sender/domain verification) is the one
// open question this route cannot resolve on its own — see
// docs/production-observability-runbook.md §2's existing note on this.
// Not added to vercel.json's crons list yet — that, and confirming
// Resend readiness, are the explicit, separate "enable" steps.

function hasAnyFailure(summary: FailureMonitoringSummary): boolean {
  return (
    summary.webhookFailuresByCode.length > 0 ||
    summary.webhookStalePendingCount > 0 ||
    summary.invoiceEmailFailuresByStatusAndReason.length > 0 ||
    summary.invoiceEmailStalePendingCount > 0 ||
    summary.pdfArchiveManualReviewPendingCount > 0 ||
    summary.pdfArchiveInconsistentClaimStateCount > 0
  );
}

function formatSummaryLines(summary: FailureMonitoringSummary): string[] {
  const lines: string[] = [];
  for (const bucket of summary.webhookFailuresByCode) {
    lines.push(`Webhook FAILED (${bucket.failureCode ?? "no code recorded"}): ${bucket.count}`);
  }
  if (summary.webhookStalePendingCount > 0) {
    lines.push(`Webhook stale PENDING: ${summary.webhookStalePendingCount}`);
  }
  for (const bucket of summary.invoiceEmailFailuresByStatusAndReason) {
    lines.push(`Invoice email ${bucket.status} (${bucket.failureReason ?? "no reason recorded"}): ${bucket.count}`);
  }
  if (summary.invoiceEmailStalePendingCount > 0) {
    lines.push(`Invoice email stale PENDING: ${summary.invoiceEmailStalePendingCount}`);
  }
  if (summary.pdfArchiveManualReviewPendingCount > 0) {
    lines.push(`PDF archive manual-review pending: ${summary.pdfArchiveManualReviewPendingCount}`);
  }
  if (summary.pdfArchiveInconsistentClaimStateCount > 0) {
    lines.push(`PDF archive inconsistent claim state: ${summary.pdfArchiveInconsistentClaimStateCount}`);
  }
  return lines;
}

async function alertAdmins(fromEmail: string, adminEmails: string[], summary: FailureMonitoringSummary): Promise<void> {
  const lines = formatSummaryLines(summary);
  const subject = "Aqenra failure monitoring: action needed";
  const windowNote = `Window: ${summary.windowStart.toISOString()} to ${summary.generatedAt.toISOString()}.`;
  const text = `The automated failure-monitoring check found non-zero counts:\n\n${lines.join("\n")}\n\n${windowNote}\n\nSee /platform-admin/observability for the full page, and docs/production-observability-runbook.md for how to interpret and respond to each signal.`;
  const html = `<p>The automated failure-monitoring check found non-zero counts:</p><ul>${lines.map((l) => `<li>${l}</li>`).join("")}</ul><p>${windowNote}</p><p>See /platform-admin/observability for the full page, and docs/production-observability-runbook.md for how to interpret and respond to each signal.</p>`;

  for (const to of adminEmails) {
    await sendEmailViaResend({ to, from: fromEmail, subject, html, text });
  }
}

/**
 * Daily (via Vercel Cron, once wired up) independent push-alert for the
 * same durable failure state docs/production-observability-runbook.md
 * §9's page already shows on demand. Read-only — this route never
 * writes to WebhookEvent, InvoiceEmailAttempt, or InvoicePdfArchiveObject.
 * Only sends an email when at least one tracked count is non-zero.
 */
export async function GET(request: Request) {
  const authError = requireCronAuth(request);
  if (authError) return authError;

  const limitCheck = checkRateLimit(CRON_JOB_LIMIT, "failure-monitoring-alert");
  if (limitCheck.limited) {
    return NextResponse.json({ error: limitCheck.message }, { status: 429 });
  }

  const fromEmail = process.env.INVITATION_FROM_EMAIL;
  const adminEmails = (process.env.PLATFORM_ADMIN_EMAILS ?? "")
    .split(",")
    .map((email) => email.trim())
    .filter(Boolean);

  if (!fromEmail || adminEmails.length === 0) {
    console.error("[failure-monitoring-alert] not configured: missing INVITATION_FROM_EMAIL or PLATFORM_ADMIN_EMAILS.");
    return NextResponse.json({ error: "Not configured." }, { status: 500 });
  }

  const summary = await computeFailureMonitoringCounts();

  if (!hasAnyFailure(summary)) {
    return NextResponse.json({ status: "ok" });
  }

  await alertAdmins(fromEmail, adminEmails, summary);
  return NextResponse.json({ status: "alerted" });
}
