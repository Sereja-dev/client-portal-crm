import { NextResponse } from "next/server";
import { requireCronAuth } from "@/lib/cron/auth";
import { checkRateLimit, CRON_JOB_LIMIT } from "@/lib/rate-limit";
import { sendEmailViaResend } from "@/lib/email/resend-client";

// Never statically cached/optimized — this must actually run every time
// Vercel Cron (or a manual authorized call) hits it.
export const dynamic = "force-dynamic";

// Deliberately NOT a GitHub Actions workflow, and NOT triggered by the
// same scheduler that runs the backup-creation workflow itself: the
// whole point of this check is to catch a backup that never ran at all
// (a missed GitHub Actions schedule — GitHub disables a scheduled
// workflow after 60 days with no activity on the default branch, among
// other possible gaps) — a check built on the same scheduler could not,
// even in principle, detect its own scheduler failing. Vercel Cron is a
// fully independent system from GitHub Actions.
//
// Prerequisites this route depends on, NONE of which exist yet:
//   - BACKUP_REPO_READONLY_TOKEN: a fine-grained GitHub PAT, read-only,
//     scoped to ONLY the aqenra-backups repository's contents.
//   - A Vercel Cron entry in vercel.json pointing at this route — not
//     added yet; see docs/backup-automation-design.md for why.
//   - RESEND_API_KEY / INVITATION_FROM_EMAIL / PLATFORM_ADMIN_EMAILS
//     already exist for other purposes; reused here as-is.
const BACKUP_REPO = "Sereja-dev/aqenra-backups";
// 30 days, not a daily-backup threshold: see
// docs/backup-automation-design.md's conclusion that no backup
// automation is enabled — today's backups are manual and occasional, so
// a short threshold tuned for a daily automated job would alert
// constantly and become noise instead of a signal. This is a "has this
// been completely forgotten about" check, not a "did last night's job
// succeed" check. Re-tune this if backup automation (or a committed
// manual cadence) is ever actually enabled.
const STALE_AFTER_HOURS = 24 * 30;

async function getLatestBackupCommitDate(token: string): Promise<Date | null> {
  const response = await fetch(`https://api.github.com/repos/${BACKUP_REPO}/commits?per_page=1`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
    },
  });
  if (!response.ok) return null;

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return null;
  }
  if (!Array.isArray(body) || body.length === 0) return null;

  const entry = body[0] as Record<string, unknown>;
  const commit = entry?.commit as Record<string, unknown> | undefined;
  const committer = commit?.committer as Record<string, unknown> | undefined;
  const dateStr = committer?.date;
  if (typeof dateStr !== "string") return null;

  const parsed = new Date(dateStr);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

async function alertAdmins(fromEmail: string, adminEmails: string[], reason: string): Promise<void> {
  const subject = "Aqenra backup health check: action needed";
  const text = `The automated backup health check found a problem: ${reason}.\n\nCheck the aqenra-backups repository and the backup workflow's run history.`;
  const html = `<p>The automated backup health check found a problem: ${reason}.</p><p>Check the aqenra-backups repository and the backup workflow's run history.</p>`;

  for (const to of adminEmails) {
    await sendEmailViaResend({ to, from: fromEmail, subject, html, text });
  }
}

/**
 * Daily (via Vercel Cron, once wired up) independent check: does
 * aqenra-backups have a commit newer than STALE_AFTER_HOURS? Read-only —
 * this route never writes to that repository or to Production. A
 * network failure, an unparseable response, or a genuinely stale backup
 * are all treated as "alert" rather than "fine", since the whole point
 * is to surface "something about this is not confirmed to be working",
 * not only the narrow "the file's timestamp is old" case.
 */
export async function GET(request: Request) {
  const authError = requireCronAuth(request);
  if (authError) return authError;

  const limitCheck = checkRateLimit(CRON_JOB_LIMIT, "backup-health-check");
  if (limitCheck.limited) {
    return NextResponse.json({ error: limitCheck.message }, { status: 429 });
  }

  const token = process.env.BACKUP_REPO_READONLY_TOKEN;
  const fromEmail = process.env.INVITATION_FROM_EMAIL;
  const adminEmails = (process.env.PLATFORM_ADMIN_EMAILS ?? "")
    .split(",")
    .map((email) => email.trim())
    .filter(Boolean);

  if (!token || !fromEmail || adminEmails.length === 0) {
    console.error("[backup-health-check] not configured: missing BACKUP_REPO_READONLY_TOKEN, INVITATION_FROM_EMAIL, or PLATFORM_ADMIN_EMAILS.");
    return NextResponse.json({ error: "Not configured." }, { status: 500 });
  }

  const latest = await getLatestBackupCommitDate(token);
  if (latest === null) {
    await alertAdmins(fromEmail, adminEmails, "could not determine the latest backup commit date (network or API failure)");
    return NextResponse.json({ status: "check_failed" });
  }

  const ageHours = (Date.now() - latest.getTime()) / 3_600_000;
  if (ageHours > STALE_AFTER_HOURS) {
    await alertAdmins(fromEmail, adminEmails, `the latest backup commit is ${ageHours.toFixed(1)} hours old (threshold: ${STALE_AFTER_HOURS}h)`);
    return NextResponse.json({ status: "stale", ageHours });
  }

  return NextResponse.json({ status: "ok", ageHours });
}
