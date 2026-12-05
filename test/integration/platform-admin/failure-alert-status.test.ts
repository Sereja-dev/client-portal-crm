import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as failureMonitoring from "@/lib/observability/failure-monitoring";
import { getFailureAlertStatus } from "@/lib/platform-admin/queries/failure-alert-status";
import { seedTestData, cleanupTestData, type TestFixtures } from "../../fixtures/seed";
import { setMockAuthUser, resetAuthMock } from "../../support/auth-mock";

/**
 * getFailureAlertStatus()'s own reduction and error-handling logic —
 * execution-level authorization is covered separately in
 * execution-authorization.test.ts, alongside every other Platform Admin
 * query. The underlying aggregate correctness of
 * computeFailureMonitoringCounts() itself is already exhaustively
 * covered in failure-monitoring.test.ts against real seeded data; this
 * file controls that function's return value directly instead of
 * re-deriving the same fixtures, so it tests exactly what this one
 * function adds: summing into webhookFailureCount/invoiceEmailFailureCount,
 * the hasFailures decision, and — the part that must never regress
 * silently — distinguishing "checked, clear" from "check itself failed".
 */

const PLATFORM_ADMIN_TEST_EMAIL = "platform-admin-failure-alert-status-test@example.com";
const ORIGINAL_PLATFORM_ADMIN_EMAILS = process.env.PLATFORM_ADMIN_EMAILS;

let fixtures: TestFixtures;

beforeAll(async () => {
  fixtures = await seedTestData();
  process.env.PLATFORM_ADMIN_EMAILS = PLATFORM_ADMIN_TEST_EMAIL;
  setMockAuthUser({ id: "platform-admin-failure-alert-status-test", email: PLATFORM_ADMIN_TEST_EMAIL });
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  resetAuthMock();
  await cleanupTestData(fixtures);
  if (ORIGINAL_PLATFORM_ADMIN_EMAILS === undefined) {
    delete process.env.PLATFORM_ADMIN_EMAILS;
  } else {
    process.env.PLATFORM_ADMIN_EMAILS = ORIGINAL_PLATFORM_ADMIN_EMAILS;
  }
});

function baseSummary(overrides: Partial<failureMonitoring.FailureMonitoringSummary> = {}): failureMonitoring.FailureMonitoringSummary {
  const now = new Date("2020-01-01T00:00:00.000Z");
  return {
    windowStart: new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000),
    generatedAt: now,
    webhookFailuresByCode: [],
    webhookStalePendingCount: 0,
    invoiceEmailFailuresByStatusAndReason: [],
    invoiceEmailStalePendingCount: 0,
    pdfArchiveManualReviewPendingCount: 0,
    pdfArchiveInconsistentClaimStateCount: 0,
    ...overrides,
  };
}

describe("getFailureAlertStatus — clear state", () => {
  it("reports checked: true, hasFailures: false when every underlying count is zero", async () => {
    vi.spyOn(failureMonitoring, "computeFailureMonitoringCounts").mockResolvedValue(baseSummary());
    const status = await getFailureAlertStatus();
    expect(status).toEqual({
      checked: true,
      hasFailures: false,
      webhookFailureCount: 0,
      invoiceEmailFailureCount: 0,
      generatedAt: "2020-01-01T00:00:00.000Z",
    });
  });

  it("stays clear even when the unrelated PDF archive counts are non-zero — this indicator is deliberately scoped to webhook and invoice email only", async () => {
    vi.spyOn(failureMonitoring, "computeFailureMonitoringCounts").mockResolvedValue(
      baseSummary({ pdfArchiveManualReviewPendingCount: 3, pdfArchiveInconsistentClaimStateCount: 2 }),
    );
    const status = await getFailureAlertStatus();
    expect(status.checked).toBe(true);
    if (status.checked) {
      expect(status.hasFailures).toBe(false);
      expect(status.webhookFailureCount).toBe(0);
      expect(status.invoiceEmailFailureCount).toBe(0);
    }
  });
});

describe("getFailureAlertStatus — alert state", () => {
  it("sums webhook failuresByCode and stalePendingCount into one webhookFailureCount", async () => {
    vi.spyOn(failureMonitoring, "computeFailureMonitoringCounts").mockResolvedValue(
      baseSummary({
        webhookFailuresByCode: [
          { failureCode: "signature_invalid", count: 2 },
          { failureCode: "unhandled_event_type", count: 1 },
        ],
        webhookStalePendingCount: 4,
      }),
    );
    const status = await getFailureAlertStatus();
    expect(status.checked).toBe(true);
    if (status.checked) {
      expect(status.webhookFailureCount).toBe(7);
      expect(status.invoiceEmailFailureCount).toBe(0);
      expect(status.hasFailures).toBe(true);
    }
  });

  it("sums invoice email failuresByStatusAndReason and stalePendingCount into one invoiceEmailFailureCount", async () => {
    vi.spyOn(failureMonitoring, "computeFailureMonitoringCounts").mockResolvedValue(
      baseSummary({
        invoiceEmailFailuresByStatusAndReason: [
          { status: "FAILED", failureReason: "provider_error", count: 3 },
          { status: "UNKNOWN", failureReason: null, count: 1 },
        ],
        invoiceEmailStalePendingCount: 2,
      }),
    );
    const status = await getFailureAlertStatus();
    expect(status.checked).toBe(true);
    if (status.checked) {
      expect(status.webhookFailureCount).toBe(0);
      expect(status.invoiceEmailFailureCount).toBe(6);
      expect(status.hasFailures).toBe(true);
    }
  });

  it("hasFailures is true when only one of the two tracked categories is non-zero", async () => {
    vi.spyOn(failureMonitoring, "computeFailureMonitoringCounts").mockResolvedValue(
      baseSummary({ webhookStalePendingCount: 1 }),
    );
    const status = await getFailureAlertStatus();
    expect(status.checked).toBe(true);
    if (status.checked) expect(status.hasFailures).toBe(true);
  });
});

describe("getFailureAlertStatus — unavailable state (the check itself fails)", () => {
  it("returns checked: false, never a count, when the underlying aggregate throws", async () => {
    vi.spyOn(failureMonitoring, "computeFailureMonitoringCounts").mockRejectedValue(new Error("connection refused"));
    const status = await getFailureAlertStatus();
    expect(status).toEqual({ checked: false });
  });

  it("checked: false is never mistaken for checked: true, hasFailures: false by a caller doing a plain truthiness check on hasFailures", async () => {
    vi.spyOn(failureMonitoring, "computeFailureMonitoringCounts").mockRejectedValue(new Error("boom"));
    const status = await getFailureAlertStatus();
    // The whole point of the discriminated union: a caller MUST check
    // `status.checked` before it can even access `hasFailures` at all —
    // TypeScript's own control-flow narrowing makes "checked: false" and
    // "hasFailures" mutually exclusive on this type, not merely a runtime
    // convention. This assertion documents that this is still true for
    // the error path specifically.
    expect("hasFailures" in status).toBe(false);
  });
});
