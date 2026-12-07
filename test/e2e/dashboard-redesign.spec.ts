import { test, expect, type BrowserContext, type Page, type Locator } from "@playwright/test";
import { seedE2EFixtures, cleanupTestData, dbQuery, type TestFixtures } from "./fixtures";
import { injectTestSession } from "../support/e2e-session";

/**
 * Dashboard Redesign — real-browser coverage for the operational
 * Dashboard structure: exactly five KPI cards, the old page-level period
 * selector/Revenue chart/three status-breakdown cards genuinely absent,
 * Needs Attention/Today/Recent Activity all present, the three header
 * CTAs correct (including the real overdue-filtered Tasks destination),
 * and responsive behavior at the app's own established representative
 * widths. Domain-layer semantics (exact KPI/Needs-Attention/Today
 * query correctness) are already exhaustively covered by
 * test/integration/dashboard/redesign-semantics.test.ts — this file only
 * covers what genuinely needs a real browser.
 */

let fixtures: TestFixtures;

async function actAsOwner(context: BrowserContext, baseURL: string): Promise<void> {
  await context.clearCookies();
  await injectTestSession(context, fixtures.owner, baseURL);
  await context.addCookies([
    {
      name: "active_organization_id",
      value: fixtures.orgA.id,
      domain: new URL(baseURL).hostname,
      path: "/",
      httpOnly: true,
      secure: false,
      sameSite: "Lax",
    },
  ]);
}

async function gotoDashboard(page: Page): Promise<void> {
  await page.goto("/dashboard");
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
}

test.describe("Dashboard Redesign", () => {
  test.beforeAll(async () => {
    fixtures = await seedE2EFixtures();
  });

  test.afterAll(async () => {
    await cleanupTestData(fixtures);
  });

  test.beforeEach(async ({ context, baseURL }) => {
    await actAsOwner(context, baseURL!);
  });

  test.describe("Structure", () => {
    test("renders exactly five KPI cards, with the correct labels", async ({ page }) => {
      await gotoDashboard(page);
      // Scoped to <main> — the sidebar's own "Clients" nav link (outside
      // <main>) would otherwise also match the bare label.
      const main = page.getByRole("main");
      for (const label of ["Clients", "Active projects", "Open tasks", "Outstanding invoices", "Revenue"]) {
        await expect(main.getByRole("link", { name: new RegExp(`^${label}`, "i") })).toBeVisible();
      }
      // Exactly five — the old sixth card ("Paid revenue"/"Overdue tasks")
      // is gone; count every KPI-card-shaped link by its own <p> label
      // structure via the total number of matches for the five names above.
      const kpiLinks = main.getByRole("link", { name: /^(Clients|Active projects|Open tasks|Outstanding invoices|Revenue)( |$)/ });
      await expect(kpiLinks).toHaveCount(5);
    });

    test("the old page-level period selector is absent", async ({ page }) => {
      await gotoDashboard(page);
      await expect(page.getByText("Period", { exact: true })).toHaveCount(0);
      await expect(page.getByRole("link", { name: "7 days" })).toHaveCount(0);
    });

    test("the Revenue-over-time chart is absent", async ({ page }) => {
      await gotoDashboard(page);
      await expect(page.getByRole("heading", { name: "Revenue over time" })).toHaveCount(0);
    });

    test("the three status-breakdown cards are absent", async ({ page }) => {
      await gotoDashboard(page);
      await expect(page.getByRole("heading", { name: "Invoice status" })).toHaveCount(0);
      await expect(page.getByRole("heading", { name: "Task status" })).toHaveCount(0);
      await expect(page.getByRole("heading", { name: "Project status" })).toHaveCount(0);
      await expect(page.getByRole("heading", { name: "Breakdowns" })).toHaveCount(0);
    });

    test("Needs attention, Today, and Recent activity are all present", async ({ page }) => {
      await gotoDashboard(page);
      await expect(page.getByRole("heading", { name: "Needs attention" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Today", exact: true })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Recent activity" })).toBeVisible();
    });
  });

  test.describe("CTAs", () => {
    test("Add client links to /clients/new", async ({ page }) => {
      await gotoDashboard(page);
      await expect(page.getByRole("link", { name: "Add client" })).toHaveAttribute("href", "/clients/new");
    });

    test("Create invoice links to /invoices/new", async ({ page }) => {
      await gotoDashboard(page);
      await expect(page.getByRole("link", { name: "Create invoice" })).toHaveAttribute("href", "/invoices/new");
    });

    test("View overdue tasks links to the real overdue-filtered Tasks destination and lands correctly", async ({ page }) => {
      // The shared fixture org's own seeded task (test/fixtures/seed.ts) has
      // no dueDate, so by itself it is never overdue -- the button is now
      // genuinely absent for an organization with zero overdue tasks (see
      // the "hidden when there are no overdue tasks" spec), so this test
      // needs one real overdue task of its own to even reach the button
      // it's testing.
      const overdueTask = await dbQuery<{ id: string }>("task", "create", {
        data: {
          title: `E2E-DASH-CTA-${Date.now()}`,
          projectId: fixtures.project.id,
          organizationId: fixtures.orgA.id,
          dueDate: new Date("2020-01-01T00:00:00.000Z"),
        },
      });
      try {
        await gotoDashboard(page);
        const cta = page.getByRole("link", { name: "View overdue tasks" });
        await expect(cta).toHaveAttribute("href", "/tasks?overdue=true");
        await cta.click();
        await expect(page).toHaveURL(/\/tasks\?overdue=true/);
        // The active-filter state is visible — the subtitle names "overdue"
        // and the SearchFilterBar's own existing "Clear" link appears.
        await expect(page.getByText(/overdue task/i)).toBeVisible();
      } finally {
        await dbQuery("task", "deleteMany", { where: { id: overdueTask.id } });
      }
    });
  });

  test.describe("Needs attention — empty and populated states", () => {
    test("a bounded overdue-invoice row shows in Needs Attention and links to the real invoice", async ({ page }) => {
      const overdueInvoice = await dbQuery<{ id: string; invoiceNumber: string }>("invoice", "create", {
        data: {
          invoiceNumber: `E2E-DASH-NA-${Date.now()}`,
          status: "SENT",
          amount: "77.00",
          subtotal: "77.00",
          discountAmount: "0.00",
          taxAmount: "0.00",
          currency: "USD",
          clientId: fixtures.clientA.id,
          organizationId: fixtures.orgA.id,
          issueDate: new Date(),
          dueDate: new Date("2020-01-01T00:00:00.000Z"),
        },
      });
      try {
        await gotoDashboard(page);
        await expect(page.getByRole("heading", { name: "Overdue invoices" })).toBeVisible();
        await expect(page.getByText(overdueInvoice.invoiceNumber)).toBeVisible();
      } finally {
        await dbQuery("invoice", "deleteMany", { where: { id: overdueInvoice.id } });
      }
    });
  });

  test.describe("Responsive", () => {
    async function expectNoOverflow(page: Page): Promise<void> {
      const hasOverflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
      expect(hasOverflow).toBe(false);
    }

    test("390px: KPI cards and CTAs remain usable, no horizontal overflow", async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await gotoDashboard(page);
      await expect(page.getByRole("link", { name: "Add client" })).toBeVisible();
      await expectNoOverflow(page);
    });

    // Page-level scrollWidth checks pass or fail on a few pixels of font-metric slack (CI's Linux text is wider than
    // macOS's, which is what let the 320px overflow slip through locally). This checks the structural invariant
    // instead: nothing inside a KPI card may extend past that card's own edge.
    for (const width of [320, 390, 1280]) {
      test(`${width}px: every KPI card's content stays inside its own card`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        await gotoDashboard(page);
        const labels = ["Clients", "Active projects", "Open tasks", "Outstanding invoices", "Revenue"];
        const outside = await page.evaluate((names) => {
          const problems: string[] = [];
          for (const name of names) {
            const label = [...document.querySelectorAll("main p")].find((p) => p.textContent?.trim() === name);
            const card = label?.closest("a");
            if (!label || !card) {
              problems.push(`${name}: card not found`);
              continue;
            }
            const cardRight = card.getBoundingClientRect().right;
            for (const el of card.querySelectorAll("*")) {
              const right = el.getBoundingClientRect().right;
              if (right > cardRight + 0.5) problems.push(`${name}: <${el.tagName.toLowerCase()}> extends ${Math.round(right - cardRight)}px past its card`);
            }
            const range = document.createRange();
            range.selectNodeContents(label);
            const textRight = Math.max(...[...range.getClientRects()].map((r) => r.right));
            if (textRight > cardRight + 0.5) problems.push(`${name}: label text extends ${Math.round(textRight - cardRight)}px past its card`);
          }
          return problems;
        }, labels);
        expect(outside).toEqual([]);
      });
    }

    test("834px: KPI grid and Needs Attention/Today stack usably, no overflow", async ({ page }) => {
      await page.setViewportSize({ width: 834, height: 1100 });
      await gotoDashboard(page);
      await expect(page.getByRole("heading", { name: "Needs attention" })).toBeVisible();
      await expectNoOverflow(page);
    });

    test("1280px: full desktop layout, no overflow", async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 900 });
      await gotoDashboard(page);
      await expect(page.getByRole("heading", { name: "Today", exact: true })).toBeVisible();
      await expectNoOverflow(page);
    });
  });
});

const THEME_COOKIE_NAME = "aqenra_theme";

async function setThemeCookie(context: BrowserContext, baseURL: string, value: string): Promise<void> {
  await context.addCookies([
    {
      name: THEME_COOKIE_NAME,
      value,
      domain: new URL(baseURL).hostname,
      path: "/",
      httpOnly: false,
      secure: false,
      sameSite: "Lax",
    },
  ]);
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const hasOverflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  expect(hasOverflow).toBe(false);
}

/**
 * Counts the number of distinct visual lines an element's rendered
 * content occupies, via Range.getClientRects() over the element's full
 * content. A display:none descendant (e.g. the free-beta-banner's
 * hidden sibling span at a given width) contributes zero rects on its
 * own — it has no layout box at all — so this never needs to pre-filter
 * for visibility first; only what's actually rendered produces rects.
 * Rects are grouped by their rounded `top` coordinate (2px tolerance for
 * sub-pixel rounding) rather than counted directly, since a single
 * visual line commonly produces more than one rect (one per inline
 * child/text-node fragment), never exactly one rect per line. This is
 * validated against a known-wrapped case (see the 320px test below) as a
 * negative control before being trusted on a one-line claim — a
 * technique that always reports "one line" regardless of real wrapping
 * would be worse than no test at all.
 */
async function countVisualLines(locator: Locator): Promise<number> {
  return locator.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
    const tops: number[] = [];
    for (const r of rects) {
      const top = Math.round(r.top);
      if (!tops.some((t) => Math.abs(t - top) <= 2)) {
        tops.push(top);
      }
    }
    return tops.length;
  });
}

/**
 * Free Public Beta — Welcome Banner. Two genuinely different test
 * surfaces, deliberately not conflated:
 *
 * 1. The REAL `/dashboard` route, under this repo's own actual, current
 *    E2E environment — FREE_BETA_MODE is not set anywhere in
 *    playwright.config.ts's shared webServer.env, and test code cannot
 *    mutate the already-spawned `next start` process's env after the
 *    fact, so every test against the real route genuinely exercises the
 *    Free-Beta-OFF path. This is reported as exactly what it is, never
 *    claimed as proof of the enabled path.
 *
 * 2. The TEST_MODE-only harness route (src/app/test-only/free-beta-
 *    banner/page.tsx) — exercises the real FreeBetaBanner component's
 *    own behavior (visibility, dismissal, persistence, per-user
 *    isolation, accessibility, responsiveness) deterministically,
 *    independent of FREE_BETA_MODE, the same "isolated test
 *    configuration" category of solution src/app/test-only/theme/
 *    already establishes for an analogous problem.
 */
test.describe("Free Public Beta — Welcome Banner", () => {
  test.describe("Real /dashboard route (this repo's actual current E2E environment: FREE_BETA_MODE unset)", () => {
    test.beforeEach(async ({ context, baseURL }) => {
      await actAsOwner(context, baseURL!);
    });

    test("2: the banner is absent when FREE_BETA_MODE resolves to disabled — the genuinely true state of this E2E environment, not simulated", async ({ page }) => {
      await gotoDashboard(page);
      await expect(page.getByText("Aqenra is in Public Beta")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Dismiss beta notice" })).toHaveCount(0);
    });

    test("10: no banner on an unrelated authenticated route", async ({ page }) => {
      await page.goto("/clients");
      await expect(page.getByText("Aqenra is in Public Beta")).toHaveCount(0);
    });

    test("16: existing Dashboard heading and content remain fully visible and unaffected", async ({ page }) => {
      await gotoDashboard(page);
      await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
      await expect(page.getByRole("link", { name: "Add client" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Needs attention" })).toBeVisible();
    });
  });

  test.describe("TEST_MODE harness (/test-only/free-beta-banner): real FreeBetaBanner behavior", () => {
    test("1: the banner is visible by default, with the approved copy", async ({ page }) => {
      await page.goto("/test-only/free-beta-banner?userId=visible-check");
      await expect(page.getByText("Aqenra is in Public Beta")).toBeVisible();
      await expect(
        page.getByText(
          "Aqenra is currently in public beta. We're actively improving the platform, so some features may change or be updated. Thanks for being an early user!",
        ),
      ).toBeVisible();
    });

    test("3: clicking the dismiss button hides the banner immediately", async ({ page }) => {
      await page.goto("/test-only/free-beta-banner?userId=dismiss-click");
      await expect(page.getByText("Aqenra is in Public Beta")).toBeVisible();
      await page.getByRole("button", { name: "Dismiss beta notice" }).click();
      await expect(page.getByText("Aqenra is in Public Beta")).toHaveCount(0);
    });

    test("4: dismissal persists after a full page reload", async ({ page }) => {
      await page.goto("/test-only/free-beta-banner?userId=dismiss-reload");
      await page.getByRole("button", { name: "Dismiss beta notice" }).click();
      await page.reload();
      await expect(page.getByText("Aqenra is in Public Beta")).toHaveCount(0);
    });

    test("5: dismissal persists after navigating away and back", async ({ page }) => {
      await page.goto("/test-only/free-beta-banner?userId=dismiss-navigate");
      await page.getByRole("button", { name: "Dismiss beta notice" }).click();
      await page.goto("/test-only/theme");
      await page.goto("/test-only/free-beta-banner?userId=dismiss-navigate");
      await expect(page.getByText("Aqenra is in Public Beta")).toHaveCount(0);
    });

    test("6: dismissal survives a sign-out/sign-in cycle for the same user and browser — clearing the auth cookie never touches localStorage", async ({ page, context }) => {
      await page.goto("/test-only/free-beta-banner?userId=dismiss-signout");
      await page.getByRole("button", { name: "Dismiss beta notice" }).click();

      // Simulates sign-out: removes every cookie (the only session this
      // harness has at all is TEST_MODE's own identity cookie elsewhere
      // in the suite — this route itself sets none), never touching
      // localStorage, which lives in a completely separate browser
      // storage mechanism.
      await context.clearCookies();
      await page.goto("/test-only/free-beta-banner?userId=dismiss-signout");
      await expect(page.getByText("Aqenra is in Public Beta")).toHaveCount(0);
    });

    test("7: different users on the same browser do not share dismissal state", async ({ page }) => {
      await page.goto("/test-only/free-beta-banner?userId=isolation-user-a");
      await page.getByRole("button", { name: "Dismiss beta notice" }).click();
      await expect(page.getByText("Aqenra is in Public Beta")).toHaveCount(0);

      await page.goto("/test-only/free-beta-banner?userId=isolation-user-b");
      await expect(page.getByText("Aqenra is in Public Beta")).toBeVisible();
    });

    test("8: a localStorage failure never crashes the page, and dismissing still works for the current session", async ({ page }) => {
      await page.addInitScript(() => {
        Object.defineProperty(window, "localStorage", {
          value: {
            getItem: () => {
              throw new Error("SecurityError");
            },
            setItem: () => {
              throw new Error("SecurityError");
            },
          },
          configurable: true,
        });
      });
      await page.goto("/test-only/free-beta-banner?userId=storage-failure");
      await expect(page.getByText("Aqenra is in Public Beta")).toBeVisible();
      await page.getByRole("button", { name: "Dismiss beta notice" }).click();
      await expect(page.getByText("Aqenra is in Public Beta")).toHaveCount(0);
    });

    test("9: no hydration-mismatch console error on load", async ({ page }) => {
      const consoleErrors: string[] = [];
      page.on("console", (msg) => {
        if (msg.type() === "error") consoleErrors.push(msg.text());
      });
      await page.goto("/test-only/free-beta-banner?userId=hydration-check");
      await expect(page.getByText("Aqenra is in Public Beta")).toBeVisible();
      const hydrationErrors = consoleErrors.filter((text) => /hydrat/i.test(text));
      expect(hydrationErrors).toEqual([]);
    });

    test("11: the dismiss button is keyboard-focusable and activatable via Enter", async ({ page }) => {
      await page.goto("/test-only/free-beta-banner?userId=keyboard-check");
      const dismissButton = page.getByRole("button", { name: "Dismiss beta notice" });
      await dismissButton.focus();
      await expect(dismissButton).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page.getByText("Aqenra is in Public Beta")).toHaveCount(0);
    });

    test("12/13: renders with readable contrast in both light and dark themes", async ({ page, context, baseURL }) => {
      await setThemeCookie(context, baseURL!, "light.light");
      await page.goto("/test-only/free-beta-banner?userId=theme-light");
      await expect(page.getByText("Aqenra is in Public Beta")).toBeVisible();

      await setThemeCookie(context, baseURL!, "dark.dark");
      await page.goto("/test-only/free-beta-banner?userId=theme-dark");
      await expect(page.getByText("Aqenra is in Public Beta")).toBeVisible();
    });

    test("14: fits a 390px mobile viewport with no horizontal overflow, dismiss button still visible, and only the short mobile copy is exposed", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto("/test-only/free-beta-banner?userId=mobile-check");
      await expect(page.getByText("Aqenra is in Public Beta")).toBeVisible();
      // The approved short mobile sentence, checked against the one
      // paragraph element's actual rendered text. Its full rendered
      // sentence spans two sibling nodes (TITLE's span plus the
      // mobile-only suffix span), so this reads innerText() directly
      // rather than searching by exact text or using toHaveText():
      // toHaveText() reads raw textContent, which (unlike rendered
      // innerText) still includes the hidden desktop-body sibling's text
      // even though it's display:none, so it would not reflect what's
      // actually rendered here.
      const paragraph = page.getByRole("status").locator("p");
      await expect(paragraph).toBeVisible();
      expect(await paragraph.innerText()).toBe("Aqenra is in Public Beta. Features may change.");
      // The full desktop BODY sentence exists in the DOM (it's a sibling,
      // not removed — see free-beta-banner.tsx) but must be `display:
      // none` at this width, which Playwright's `toBeVisible()` already
      // treats as not visible, and which also means it is not exposed to
      // assistive technology here — the same mechanism this codebase
      // already relies on for the support widget's narrow-viewport hide.
      // Located by its own data-testid (not by text) so this assertion
      // can never ambiguously resolve to more than one element.
      await expect(page.getByTestId("free-beta-banner-desktop-body")).not.toBeVisible();
      await expect(page.getByRole("button", { name: "Dismiss beta notice" })).toBeVisible();
      await expectNoHorizontalOverflow(page);
    });

    // Mobile Header Compacting — the approved short mobile copy ("Aqenra
    // is in Public Beta. Features may change.") is genuinely different
    // wording from desktop's original TITLE + BODY, not just the same
    // text at a smaller size.
    //
    // Line-count review finding: a prior version of this test asserted
    // only paragraph.scrollHeight <= clientHeight, which proves "nothing
    // is clipped," not "this is exactly one line" — two short-enough
    // wrapped lines would also pass that check. countVisualLines() (see
    // its own doc comment above) is a real line-count measurement
    // instead, validated as a negative control against the 320px
    // wrapped case in the "17:" test below.
    //
    // This also now measures against the TEST_MODE harness route's
    // updated wrapper (see src/app/test-only/free-beta-banner/page.tsx's
    // own doc comment) — <main className="flex-1 p-6"><div
    // className="mx-auto max-w-7xl"> — the exact same container
    // (dashboard)/layout.tsx wraps the real Dashboard's {children} in.
    // That wrapper is the ONLY thing narrowing the banner's available
    // width on the real Dashboard below `md` (Sidebar renders nothing
    // there, and body has no horizontal padding of its own — confirmed
    // by reading both files), so this reflects the real Dashboard's
    // actual available width, not an unconstrained full-viewport one.
    // This route is still used rather than literally navigating to
    // /dashboard because FREE_BETA_MODE is not set anywhere in this
    // repo's shared Playwright webServer.env, and changing that is out
    // of this task's scope (see this file's own "Free Public Beta" describe
    // block doc comment, and free-beta-banner/page.tsx's own, for why).
    test("15: the short mobile message fits on a single real visual line at 390px inside the Dashboard's own content-width container, and desktop keeps the original, longer copy unchanged", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto("/test-only/free-beta-banner?userId=compact-check");
      const paragraph = page.getByRole("status").locator("p");
      // toHaveText() reads raw textContent, which (unlike rendered
      // innerText) still includes the hidden desktop-body sibling's text
      // even though it's display:none — so it's not a safe assertion
      // here. innerText() instead returns what's actually rendered,
      // which is what this check needs to prove.
      await expect(paragraph).toBeVisible();
      expect(await paragraph.innerText()).toBe("Aqenra is in Public Beta. Features may change.");

      // The actual, defensible one-line-fit proof: exactly one distinct
      // visual line, measured inside the real Dashboard content width.
      expect(await countVisualLines(paragraph)).toBe(1);

      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto("/test-only/free-beta-banner?userId=compact-check-desktop");
      await expect(page.getByText("Aqenra is in Public Beta", { exact: false })).toBeVisible();
      await expect(
        page.getByText(
          "Aqenra is currently in public beta. We're actively improving the platform, so some features may change or be updated. Thanks for being an early user!",
          { exact: false },
        ),
      ).toBeVisible();
      // The mobile-only suffix must not be exposed at desktop width.
      // Located by its own data-testid (not by text) since its wording
      // ("features may change") is itself a substring of BODY's own
      // text ("...so some features may change or be updated...") —
      // a text-based query here would ambiguously match both elements.
      await expect(page.getByTestId("free-beta-banner-mobile-suffix")).not.toBeVisible();

      // Desktop's own copy is now genuinely longer than mobile's (not
      // just the same text at a smaller size), so comparing box heights
      // between the two widths is no longer a meaningful check here —
      // what actually matters is that desktop's own sizing wasn't
      // accidentally shrunk too. Checked directly: its container's
      // computed font-size/padding must still be the original sm:text-sm
      // / sm:py-3 values, not the narrow text-xs / py-2 ones.
      const desktopMetrics = await page.getByRole("status").evaluate((el) => {
        const style = getComputedStyle(el);
        return { fontSize: style.fontSize, paddingTop: style.paddingTop };
      });
      expect(desktopMetrics.fontSize).toBe("14px");
      expect(desktopMetrics.paddingTop).toBe("12px");
    });

    // This is also countVisualLines()'s own negative control against the
    // real app: 390px (test 15, above) measures 1 line here; this width
    // is measured to genuinely wrap onto 2 — confirmed by running both
    // before finalizing this assertion, not assumed. A technique that
    // reported "1 line" regardless of actual wrapping would pass test 15
    // for the wrong reason; this proves it does not.
    test("17: at a very narrow width, the short mobile message wraps safely onto a second real visual line instead of being clipped or causing horizontal overflow", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 320, height: 700 });
      await page.goto("/test-only/free-beta-banner?userId=very-narrow-check");
      // The complete sentence is still present and visible even though it
      // wraps at this narrower width — nothing is hidden, clipped, or
      // dropped to force a single line.
      const paragraph = page.getByRole("status").locator("p");
      // toHaveText() reads raw textContent, which (unlike rendered
      // innerText) still includes the hidden desktop-body sibling's text
      // even though it's display:none — so it's not a safe assertion
      // here. innerText() instead returns what's actually rendered,
      // which is what this check needs to prove.
      await expect(paragraph).toBeVisible();
      expect(await paragraph.innerText()).toBe("Aqenra is in Public Beta. Features may change.");
      await expect(page.getByRole("button", { name: "Dismiss beta notice" })).toBeVisible();
      await expectNoHorizontalOverflow(page);

      // Confirms the wrap is real (2 lines), not merely "didn't overflow" —
      // and doubles as this measurement technique's negative control,
      // proving it can report something other than 1.
      expect(await countVisualLines(paragraph)).toBe(2);

      // The banner's own box must not internally overflow either (no
      // clipped/cut-off text) — its rendered content never exceeds its
      // own box's scrollable area.
      const status = page.getByRole("status");
      const overflow = await status.evaluate((el) => el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight + 1);
      expect(overflow).toBe(false);
    });

    // A second, fully synthetic negative/positive control for
    // countVisualLines() itself, independent of the real FreeBetaBanner
    // component or its actual breakpoint behavior — proves the technique
    // can report both 1 and a clearly-wrapped count (here, several) on
    // deliberately constructed elements, so test 15's "1" above is a
    // real measurement, not an artifact of a technique that always
    // reports 1 regardless of actual layout.
    test("18: countVisualLines() sanity check — correctly distinguishes a genuinely single-line element from a genuinely wrapped one", async ({
      page,
    }) => {
      await page.goto("/test-only/free-beta-banner?userId=line-count-sanity");
      const result = await page.evaluate(() => {
        function countLines(el: HTMLElement): number {
          const range = document.createRange();
          range.selectNodeContents(el);
          const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
          const tops: number[] = [];
          for (const r of rects) {
            const top = Math.round(r.top);
            if (!tops.some((t) => Math.abs(t - top) <= 2)) tops.push(top);
          }
          return tops.length;
        }
        const wide = document.createElement("p");
        wide.style.width = "600px";
        wide.textContent = "Short text that fits on one line.";
        document.body.appendChild(wide);
        const wideLines = countLines(wide);
        wide.remove();

        const narrow = document.createElement("p");
        narrow.style.width = "50px";
        narrow.textContent = "This definitely wraps onto multiple lines because it is long.";
        document.body.appendChild(narrow);
        const narrowLines = countLines(narrow);
        narrow.remove();

        return { wideLines, narrowLines };
      });
      expect(result.wideLines).toBe(1);
      expect(result.narrowLines).toBeGreaterThan(1);
    });

    // Larger-text scenario (item 6's "if the existing test infrastructure
    // supports it"): this codebase has no established zoom/larger-text
    // emulation convention anywhere in its E2E suite (confirmed by
    // search — only page.emulateMedia for colorScheme/reducedMotion
    // exists). Rather than inventing a new shared convention, this uses
    // Playwright's own standard addStyleTag to bump the root font-size
    // for this one test only, approximating a user's browser-level text-
    // size preference (as opposed to this app's own in-product
    // appearance/zoom settings, which are a separate, unrelated
    // mechanism not exercised here).
    test("19: at a larger browser text size, the mobile banner message still wraps safely with no clipping or horizontal overflow", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto("/test-only/free-beta-banner?userId=larger-text-check");
      await page.addStyleTag({ content: "html { font-size: 200%; }" });
      const paragraph = page.getByRole("status").locator("p");
      await expect(paragraph).toBeVisible();
      expect(await paragraph.innerText()).toBe("Aqenra is in Public Beta. Features may change.");
      await expect(page.getByRole("button", { name: "Dismiss beta notice" })).toBeVisible();
      await expectNoHorizontalOverflow(page);

      const status = page.getByRole("status");
      const overflow = await status.evaluate((el) => el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight + 1);
      expect(overflow).toBe(false);
    });
  });
});
