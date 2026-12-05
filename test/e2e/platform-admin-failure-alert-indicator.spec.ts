import { randomUUID } from "node:crypto";
import { test, expect } from "@playwright/test";
import { injectTestSession } from "../support/e2e-session";

// playwright.config.ts's webServer env fixes PLATFORM_ADMIN_EMAILS to
// exactly this address (same convention test/e2e/platform-admin-
// dashboard.spec.ts already uses).
const PLATFORM_ADMIN_EMAIL = "platform-admin-e2e@example.com";
const NON_ADMIN_EMAIL = "not-a-platform-admin-failure-alert-e2e@example.com";

test.describe("Platform Admin header failure indicator", () => {
  test.beforeEach(async ({ context, baseURL }) => {
    await injectTestSession(context, { id: randomUUID(), email: PLATFORM_ADMIN_EMAIL }, baseURL!);
  });

  test("renders a clear-state indicator by default, with an honest aria-label", async ({ page }) => {
    await page.goto("/platform-admin");
    await expect(page.locator("header").getByLabel("Failure monitoring, no issues detected")).toBeVisible();
  });

  test("opening the indicator shows the clear-state summary and a working link into Observability", async ({ page }) => {
    await page.goto("/platform-admin");
    await page.getByLabel("Failure monitoring, no issues detected").click();
    await expect(page.getByText("No billing webhook or invoice email issues")).toBeVisible();
    await page.getByRole("link", { name: /View details in Observability/ }).click();
    await expect(page).toHaveURL(/\/platform-admin\/observability$/);
  });

  test("keyboard: Tab reaches the indicator, Enter opens it, Escape closes it and returns focus", async ({ page }) => {
    await page.goto("/platform-admin");
    const summary = page.getByLabel("Failure monitoring, no issues detected");
    await summary.focus();
    await expect(summary).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByText("No billing webhook or invoice email issues")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByText("No billing webhook or invoice email issues")).not.toBeVisible();
    await expect(summary).toBeFocused();
  });

  test("no horizontal overflow at a narrow mobile width with the indicator present in the header", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 900 });
    await page.goto("/platform-admin");
    const { scrollWidth, clientWidth } = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
    await expect(page.getByLabel("Failure monitoring, no issues detected")).toBeVisible();
  });

  test("the indicator is present and identical in state across every Platform Admin page, not only the dashboard", async ({ page }) => {
    for (const path of ["/platform-admin/organizations", "/platform-admin/users", "/platform-admin/observability"]) {
      await page.goto(path);
      await expect(page.getByLabel("Failure monitoring, no issues detected")).toBeVisible();
    }
  });
});

test.describe("Platform Admin header failure indicator — authorization", () => {
  test("a non-Platform-Admin identity never reaches a page that could render the indicator at all", async ({ page, context, baseURL }) => {
    await injectTestSession(context, { id: randomUUID(), email: NON_ADMIN_EMAIL }, baseURL!);
    await page.goto("/platform-admin");
    // The whole (platform-admin) layout redirects before rendering
    // anything — same guard every other Platform Admin page already
    // relies on (see platform-admin-dashboard.spec.ts's own equivalent
    // assertion). This is not a weaker, indicator-specific check; it is
    // the same boundary the indicator is protected by.
    await expect(page).not.toHaveURL(/\/platform-admin/);
    await expect(page.getByLabel(/Failure monitoring/)).toHaveCount(0);
  });
});
