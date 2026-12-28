import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { seedE2EFixtures, cleanupTestData, dbQuery, type TestFixtures } from "./fixtures";
import { injectTestSession } from "../support/e2e-session";

/**
 * Tasks List Hydration Fix — regression coverage for a confirmed,
 * reproducible React hydration mismatch on the Tasks list (both its
 * desktop/mobile List view, TaskListWithSelection, and its Board view,
 * TaskBoardCard — the same /tasks route, toggled by `view`).
 *
 * Root cause: these are "use client" components, so each renders once
 * server-side (SSR) and again client-side during hydration. Every date
 * text on this surface (Task.dueDate via formatDateOnlyForDisplay,
 * Task.completedAt/createdAt via bare toLocaleDateString()) omitted an
 * explicit locale, which resolves to each JS engine's own ambient
 * default — the Node.js SSR process's and the visiting browser's own
 * default can genuinely differ (confirmed directly: SSR rendered
 * "06.01.2020", the browser's own hydrated DOM showed "1/6/2020" for the
 * identical date, and a real `pageerror` fired — minified React error
 * #418, "Hydration failed because the initial UI does not match what
 * was rendered on the server"). The fix pins an explicit "en-US" locale
 * at every one of those call sites, mirroring the exact, already-
 * established "Contracts hydration fix" convention in
 * contract-list-with-selection.tsx — both renders now always agree,
 * regardless of either engine's own ambient locale.
 *
 * This file deliberately forces the BROWSER's own locale and timezone
 * away from whatever the host machine happens to use (via Playwright's
 * `test.use({ locale, timezoneId })`, a per-file/per-describe context
 * override — playwright.config.ts's own global `use` block is never
 * touched), so this regression does not depend on the developer
 * machine's own ambient `LANG`/timezone to reproduce or to prove fixed.
 */

const PAST_DUE_DATE = new Date("2020-01-06T00:00:00.000Z");

async function actAsStaff(context: BrowserContext, baseURL: string, user: { id: string; email: string }, organizationId: string): Promise<void> {
  await context.clearCookies();
  await injectTestSession(context, user, baseURL);
  await context.addCookies([
    {
      name: "active_organization_id",
      value: organizationId,
      domain: new URL(baseURL).hostname,
      path: "/",
      httpOnly: true,
      secure: false,
      sameSite: "Lax",
    },
  ]);
}

/**
 * Registers both listeners BEFORE any navigation (required to observe a
 * hydration-time error, which fires during the very first paint) and
 * returns the accumulators plus a helper that waits past hydration via
 * a real, successful interaction with the page — never a blind
 * `waitForTimeout` used as a substitute for actually observing
 * hydration having completed.
 */
function watchForHydrationProblems(page: Page): { consoleMessages: { type: string; text: string }[]; pageErrors: string[] } {
  const consoleMessages: { type: string; text: string }[] = [];
  const pageErrors: string[] = [];
  page.on("console", (msg) => consoleMessages.push({ type: msg.type(), text: msg.text() }));
  page.on("pageerror", (err) => pageErrors.push(err.message));
  return { consoleMessages, pageErrors };
}

function assertNoHydrationProblems(consoleMessages: { type: string; text: string }[], pageErrors: string[]): void {
  // React error #418/#419/#425 are the minified hydration-mismatch
  // family; a dev build instead logs a non-minified "Hydration failed"/
  // "did not match" console.error. Checked broadly so this test fails
  // loudly on either build mode, rather than only matching the exact
  // string this investigation happened to observe in production mode.
  const hydrationPageErrors = pageErrors.filter((msg) => /#41[89]|#425|[Hh]ydration/.test(msg));
  expect(hydrationPageErrors, `Unexpected hydration page error(s): ${JSON.stringify(hydrationPageErrors)}`).toEqual([]);

  const hydrationConsoleMessages = consoleMessages.filter(
    (m) => (m.type === "error" || m.type === "warning") && /[Hh]ydration|did not match|#41[89]|#425/.test(m.text),
  );
  expect(
    hydrationConsoleMessages,
    `Unexpected hydration console message(s): ${JSON.stringify(hydrationConsoleMessages)}`,
  ).toEqual([]);
}

let fixtures: TestFixtures;
let overdueTaskId: string;
let noDueDateTaskId: string;

test.beforeAll(async () => {
  fixtures = await seedE2EFixtures();
  const overdue = await dbQuery<{ id: string }>("task", "create", {
    data: {
      title: "Hydration Fix Overdue Task",
      projectId: fixtures.project.id,
      organizationId: fixtures.orgA.id,
      status: "TODO",
      priority: "HIGH",
      dueDate: PAST_DUE_DATE,
    },
  });
  overdueTaskId = overdue.id;
  const noDueDate = await dbQuery<{ id: string }>("task", "create", {
    data: {
      title: "Hydration Fix No Due Date Task",
      projectId: fixtures.project.id,
      organizationId: fixtures.orgA.id,
      status: "TODO",
      priority: "MEDIUM",
    },
  });
  noDueDateTaskId = noDueDate.id;
});

test.afterAll(async () => {
  await dbQuery("task", "deleteMany", { where: { id: { in: [overdueTaskId, noDueDateTaskId] } } });
  await cleanupTestData(fixtures);
});

for (const { label, locale, timezoneId } of [
  { label: "negative UTC offset (America/Los_Angeles, UTC-8) + ru-RU browser locale", locale: "ru-RU", timezoneId: "America/Los_Angeles" },
  { label: "positive UTC offset (Asia/Tokyo, UTC+9) + de-DE browser locale", locale: "de-DE", timezoneId: "Asia/Tokyo" },
] as const) {
  test.describe(`Tasks list hydration — ${label}`, () => {
    test.use({ locale, timezoneId });

    test.beforeEach(async ({ context, baseURL }) => {
      await actAsStaff(context, baseURL!, fixtures.owner, fixtures.orgA.id);
    });

    test("List view: loads cleanly, no hydration mismatch, correct calendar day, null due date stays empty, selection and navigation remain usable, after both direct navigation and reload", async ({ page }) => {
      const watch = watchForHydrationProblems(page);

      // 1. Direct navigation.
      await page.goto("/tasks");

      // 2 + 3. The fixture task is visible, and the due date/overdue
      // marker render the correct calendar day (Jan 6, 2020) in the
      // fixed, explicit "en-US" format production now always pins —
      // never derived from this test's own locale/timezone override,
      // and never derived from the page's own already-rendered text:
      // this is the exact literal string production's own fix commits
      // to, computed independently here.
      const overdueRow = page.getByRole("row", { name: /Hydration Fix Overdue Task/ });
      await expect(overdueRow).toBeVisible();
      await expect(overdueRow).toContainText(PAST_DUE_DATE.toLocaleDateString("en-US", { timeZone: "UTC" }));
      await expect(overdueRow).toContainText("Overdue");

      // 12. Status/priority badges render correctly.
      await expect(overdueRow.getByText("Todo", { exact: true })).toBeVisible();
      await expect(overdueRow.getByText("High", { exact: true })).toBeVisible();

      // 9. A task with no due date still shows the existing empty-state dash.
      const noDueDateRow = page.getByRole("row", { name: /Hydration Fix No Due Date Task/ });
      await expect(noDueDateRow.getByText("—", { exact: true }).first()).toBeVisible();

      // 10. Row-selection remains usable — a real, observed interaction,
      // not a blind wait, that only succeeds once hydration's own event
      // handlers are actually attached.
      const checkbox = overdueRow.getByRole("checkbox", { name: "Select Hydration Fix Overdue Task" });
      await expect(checkbox).not.toBeChecked();
      await checkbox.check();
      await expect(checkbox).toBeChecked();

      // 4, 5, 6. No hydration mismatch, no React #418 page error, no
      // equivalent console warning — checked only after the above real
      // interaction has already succeeded, i.e. genuinely past
      // hydration completion.
      assertNoHydrationProblems(watch.consoleMessages, watch.pageErrors);

      // 11. Task navigation remains functional.
      await overdueRow.getByRole("link", { name: "Edit" }).click();
      await expect(page).toHaveURL(new RegExp(`/tasks/${overdueTaskId}/edit`));

      // 1. Reload, and repeat the core proof — no hydration mismatch
      // survives a fresh navigation either.
      await page.goBack();
      const watchAfterReload = watchForHydrationProblems(page);
      await page.reload();
      const reloadedRow = page.getByRole("row", { name: /Hydration Fix Overdue Task/ });
      await expect(reloadedRow).toBeVisible();
      await expect(reloadedRow).toContainText(PAST_DUE_DATE.toLocaleDateString("en-US", { timeZone: "UTC" }));
      const reloadedCheckbox = reloadedRow.getByRole("checkbox", { name: "Select Hydration Fix Overdue Task" });
      await reloadedCheckbox.check();
      await expect(reloadedCheckbox).toBeChecked();
      assertNoHydrationProblems(watchAfterReload.consoleMessages, watchAfterReload.pageErrors);
    });

    test("Board view: loads cleanly, no hydration mismatch, correct calendar day, after both direct navigation and reload", async ({ page }) => {
      const watch = watchForHydrationProblems(page);
      await page.goto("/tasks?view=board");

      // The Board (like the List view) renders both a desktop and a
      // mobile variant simultaneously (one hidden by breakpoint, not
      // absent from the DOM) — `.first()` disambiguates, same pattern
      // as this file's own List-view test scoping to a specific <tr>.
      await expect(page.getByText("Hydration Fix Overdue Task").first()).toBeVisible();
      await expect(page.getByText(`Due ${PAST_DUE_DATE.toLocaleDateString("en-US", { timeZone: "UTC" })}`).first()).toBeVisible();

      assertNoHydrationProblems(watch.consoleMessages, watch.pageErrors);

      const watchAfterReload = watchForHydrationProblems(page);
      await page.reload();
      await expect(page.getByText("Hydration Fix Overdue Task").first()).toBeVisible();
      await expect(page.getByText(`Due ${PAST_DUE_DATE.toLocaleDateString("en-US", { timeZone: "UTC" })}`).first()).toBeVisible();
      assertNoHydrationProblems(watchAfterReload.consoleMessages, watchAfterReload.pageErrors);
    });
  });
}
