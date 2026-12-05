import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SendEmailFn } from "@/lib/email/resend-client";
import type { FailureMonitoringSummary } from "@/lib/observability/failure-monitoring";

// Same reasoning as test/integration/cron/routes.test.ts and
// test/unit/cron-auth.test.ts — src/lib/cron/auth.ts imports the real
// "server-only" marker package, which throws outside Next's own
// "react-server" resolve condition.
vi.mock("server-only", () => ({}));

// This route's own responsibility is tested here — auth, the
// not-configured fail-closed path, and the alert-or-not decision — not
// computeFailureMonitoringCounts()'s own aggregation logic, which
// test/integration/platform-admin/failure-monitoring.test.ts already
// covers against real seeded data (41 passing assertions). Mocking it
// here keeps this file focused on the route's own branching and makes
// both the "no failures" and "some failures" cases exact and
// deterministic without needing database fixtures for every category.
const computeFailureMonitoringCounts = vi.hoisted(() => vi.fn<() => Promise<FailureMonitoringSummary>>());
vi.mock("@/lib/observability/failure-monitoring", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/observability/failure-monitoring")>();
  return { ...actual, computeFailureMonitoringCounts };
});

const sendEmailViaResend = vi.hoisted(() => vi.fn<SendEmailFn>(async () => ({ ok: true as const })));
vi.mock("@/lib/email/resend-client", async () => {
  const actual = await vi.importActual<typeof import("@/lib/email/resend-client")>("@/lib/email/resend-client");
  return { ...actual, sendEmailViaResend };
});

const { GET } = await import("@/app/api/cron/failure-monitoring-alert/route");

const ORIGINAL_CRON_SECRET = process.env.CRON_SECRET;
const ORIGINAL_FROM_EMAIL = process.env.INVITATION_FROM_EMAIL;
const ORIGINAL_ADMIN_EMAILS = process.env.PLATFORM_ADMIN_EMAILS;

const TEST_CRON_SECRET = "integration-test-cron-secret";

function cronRequest(headers: Record<string, string> = {}): Request {
  return new Request("http://localhost/api/cron/failure-monitoring-alert", { headers: new Headers(headers) });
}

function restoreEnv() {
  if (ORIGINAL_CRON_SECRET === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = ORIGINAL_CRON_SECRET;
  if (ORIGINAL_FROM_EMAIL === undefined) delete process.env.INVITATION_FROM_EMAIL;
  else process.env.INVITATION_FROM_EMAIL = ORIGINAL_FROM_EMAIL;
  if (ORIGINAL_ADMIN_EMAILS === undefined) delete process.env.PLATFORM_ADMIN_EMAILS;
  else process.env.PLATFORM_ADMIN_EMAILS = ORIGINAL_ADMIN_EMAILS;
}

const EMPTY_SUMMARY: FailureMonitoringSummary = {
  windowStart: new Date("2020-01-01T00:00:00.000Z"),
  generatedAt: new Date("2020-01-08T00:00:00.000Z"),
  webhookFailuresByCode: [],
  webhookStalePendingCount: 0,
  invoiceEmailFailuresByStatusAndReason: [],
  invoiceEmailStalePendingCount: 0,
  pdfArchiveManualReviewPendingCount: 0,
  pdfArchiveInconsistentClaimStateCount: 0,
};

describe("failure-monitoring-alert — authorization (real requireCronAuth, real Route Handler)", () => {
  beforeEach(() => {
    process.env.CRON_SECRET = TEST_CRON_SECRET;
  });
  afterEach(() => {
    restoreEnv();
    computeFailureMonitoringCounts.mockClear();
    sendEmailViaResend.mockClear();
  });

  it("rejects a request with no Authorization header (401)", async () => {
    const response = await GET(cronRequest());
    expect(response.status).toBe(401);
  });

  it("rejects the wrong secret (401)", async () => {
    const response = await GET(cronRequest({ authorization: "Bearer wrong-secret" }));
    expect(response.status).toBe(401);
  });

  it("with CRON_SECRET unset (simulating a misconfigured deployment), rejects even a plausible-looking bearer value", async () => {
    delete process.env.CRON_SECRET;
    const response = await GET(cronRequest({ authorization: "Bearer anything" }));
    expect(response.status).toBe(401);
  });

  it("never reads a session cookie as a substitute for the bearer secret", async () => {
    const response = await GET(cronRequest({ cookie: "some-session-cookie=anything" }));
    expect(response.status).toBe(401);
  });

  it("the correct bearer secret alone is not enough to reach the database or send any email when required config is missing", async () => {
    delete process.env.INVITATION_FROM_EMAIL;
    delete process.env.PLATFORM_ADMIN_EMAILS;

    const response = await GET(cronRequest({ authorization: `Bearer ${TEST_CRON_SECRET}` }));

    expect(response.status).toBe(500);
    expect(computeFailureMonitoringCounts).not.toHaveBeenCalled();
    expect(sendEmailViaResend).not.toHaveBeenCalled();
  });
});

describe("failure-monitoring-alert — alert decision (computeFailureMonitoringCounts and sendEmailViaResend mocked, auth always valid)", () => {
  beforeEach(() => {
    process.env.CRON_SECRET = TEST_CRON_SECRET;
    process.env.INVITATION_FROM_EMAIL = "noreply@example.com";
    process.env.PLATFORM_ADMIN_EMAILS = "admin@example.com, second-admin@example.com";
  });
  afterEach(() => {
    restoreEnv();
    computeFailureMonitoringCounts.mockClear();
    sendEmailViaResend.mockClear();
  });

  it("zero counts across every category: reports ok and never sends an email", async () => {
    computeFailureMonitoringCounts.mockResolvedValueOnce(EMPTY_SUMMARY);

    const response = await GET(cronRequest({ authorization: `Bearer ${TEST_CRON_SECRET}` }));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.status).toBe("ok");
    expect(sendEmailViaResend).not.toHaveBeenCalled();
  });

  it("a non-zero webhook failure count: reports alerted and emails every configured admin address, naming the failure code", async () => {
    computeFailureMonitoringCounts.mockResolvedValueOnce({
      ...EMPTY_SUMMARY,
      webhookFailuresByCode: [{ failureCode: "unknown_organization", count: 3 }],
    });

    const response = await GET(cronRequest({ authorization: `Bearer ${TEST_CRON_SECRET}` }));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.status).toBe("alerted");
    expect(sendEmailViaResend).toHaveBeenCalledTimes(2);
    const recipients = sendEmailViaResend.mock.calls.map((call) => call[0].to);
    expect(recipients.sort()).toEqual(["admin@example.com", "second-admin@example.com"]);
    const [{ text, html }] = sendEmailViaResend.mock.calls[0];
    expect(text).toContain("unknown_organization");
    expect(text).toContain("3");
    expect(html).toContain("unknown_organization");
  });

  it("a non-zero PDF archive count alone is still enough to trigger an alert", async () => {
    computeFailureMonitoringCounts.mockResolvedValueOnce({
      ...EMPTY_SUMMARY,
      pdfArchiveInconsistentClaimStateCount: 1,
    });

    const response = await GET(cronRequest({ authorization: `Bearer ${TEST_CRON_SECRET}` }));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.status).toBe("alerted");
    expect(sendEmailViaResend).toHaveBeenCalledTimes(2);
  });

  it("the alert email never includes a forbidden row-level field name, per docs/production-observability-runbook.md §5", async () => {
    computeFailureMonitoringCounts.mockResolvedValueOnce({
      ...EMPTY_SUMMARY,
      invoiceEmailFailuresByStatusAndReason: [{ status: "FAILED", failureReason: "provider_error", count: 2 }],
    });

    await GET(cronRequest({ authorization: `Bearer ${TEST_CRON_SECRET}` }));

    const [{ text, html }] = sendEmailViaResend.mock.calls[0];
    for (const forbidden of ["recipientEmail", "invoiceId", "providerEventId", "organizationId"]) {
      expect(text).not.toContain(forbidden);
      expect(html).not.toContain(forbidden);
    }
  });

  it("this route's own source calls requireCronAuth before checkRateLimit, same ordering convention as every other cron route", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync("src/app/api/cron/failure-monitoring-alert/route.ts", "utf8");
    const authIndex = source.indexOf("requireCronAuth(");
    const rateLimitIndex = source.indexOf("checkRateLimit(");
    expect(authIndex).toBeGreaterThan(-1);
    expect(rateLimitIndex).toBeGreaterThan(-1);
    expect(authIndex).toBeLessThan(rateLimitIndex);
  });
});
