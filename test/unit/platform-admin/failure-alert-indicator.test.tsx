import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FailureAlertIndicator } from "@/components/platform-admin/failure-alert-indicator";
import type { FailureAlertStatus } from "@/lib/platform-admin/queries/failure-alert-status";

/**
 * Static-markup render coverage for the three FailureAlertStatus states
 * — this repo has no DOM/component-interaction harness (no
 * @testing-library/react + jsdom; see page-loading.test.tsx's own
 * established precedent for renderToStaticMarkup instead). Real
 * keyboard/click interaction and the "clear" state's actual rendering
 * in a browser are covered separately in
 * test/e2e/platform-admin-failure-alert-indicator.spec.ts — this file's
 * job is proving the "alert" and "unavailable" states (which that E2E
 * suite's default fixtures never seed) render the right text, the right
 * aria-label, and never conflate "unavailable" with "clear".
 */

const CLEAR: FailureAlertStatus = { checked: true, hasFailures: false, webhookFailureCount: 0, invoiceEmailFailureCount: 0, generatedAt: "2020-01-01T00:00:00.000Z" };
const ALERT: FailureAlertStatus = {
  checked: true,
  hasFailures: true,
  webhookFailureCount: 3,
  invoiceEmailFailureCount: 2,
  generatedAt: "2020-01-01T00:00:00.000Z",
};
const UNAVAILABLE: FailureAlertStatus = { checked: false };

describe("FailureAlertIndicator — clear state", () => {
  it("renders the clear aria-label and no numeric badge", () => {
    const html = renderToStaticMarkup(<FailureAlertIndicator status={CLEAR} />);
    expect(html).toContain("Failure monitoring, no issues detected");
    expect(html).not.toMatch(/>\d+</);
  });
});

describe("FailureAlertIndicator — alert state", () => {
  it("renders the combined count in the aria-label and as a visible badge", () => {
    const html = renderToStaticMarkup(<FailureAlertIndicator status={ALERT} />);
    expect(html).toContain("Failure monitoring, 5 issues need attention");
    expect(html).toMatch(/>5</);
  });

  it("renders both category counts and the Observability link in the summary panel", () => {
    const html = renderToStaticMarkup(<FailureAlertIndicator status={ALERT} />);
    expect(html).toContain("Unresolved failures detected");
    expect(html).toContain("billing");
    expect(html).toContain("invoice email");
    expect(html).toContain("View details in Observability");
  });

  it("singular count wording for exactly one failure in a category", () => {
    const html = renderToStaticMarkup(
      <FailureAlertIndicator
        status={{ checked: true, hasFailures: true, webhookFailureCount: 1, invoiceEmailFailureCount: 0, generatedAt: "2020-01-01T00:00:00.000Z" }}
      />,
    );
    expect(html).toContain("1 issue need");
    expect(html).not.toContain("1 issues");
  });
});

describe("FailureAlertIndicator — unavailable state (the check itself failed)", () => {
  it("renders a distinct 'unavailable' aria-label and message — never the clear-state wording", () => {
    const html = renderToStaticMarkup(<FailureAlertIndicator status={UNAVAILABLE} />);
    expect(html).toContain("Failure monitoring status unavailable");
    expect(html).not.toContain("no issues detected");
    expect(html).not.toContain("Unresolved failures detected");
  });

  it("never renders a numeric badge for the unavailable state", () => {
    const html = renderToStaticMarkup(<FailureAlertIndicator status={UNAVAILABLE} />);
    expect(html).not.toMatch(/bg-danger-button/);
  });

  it("still offers the Observability link even when unavailable", () => {
    const html = renderToStaticMarkup(<FailureAlertIndicator status={UNAVAILABLE} />);
    expect(html).toContain("View details in Observability");
  });
});
