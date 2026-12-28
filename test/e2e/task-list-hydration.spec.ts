import { test, expect, type BrowserContext, type Page, type Locator } from "@playwright/test";
import { seedE2EFixtures, cleanupTestData, dbQuery, type TestFixtures } from "./fixtures";
import { injectTestSession } from "../support/e2e-session";

/**
 * Tasks List Hydration Fix — regression coverage for two confirmed
 * React hydration mismatches on the Tasks list (List view,
 * TaskListWithSelection, and Board view, TaskBoardCard — the same
 * /tasks route, toggled by `view`):
 *
 * 1. Task.dueDate (a date-only value) omitted an explicit locale,
 *    fixed by pinning "en-US" at every call site.
 * 2. Task.completedAt/createdAt (real timestamps) then still omitted
 *    an explicit timeZone, so a near-midnight-UTC value could render a
 *    genuinely different CALENDAR DAY between the server and a
 *    browser in a different timezone — fixed via useIsHydrated/
 *    formatTimestamp in task-list-with-selection.tsx: a deterministic
 *    UTC rendering before hydration (identical on the server and the
 *    first client paint, so no React #418), then the viewer's real
 *    local calendar date once mounted.
 *
 * MOBILE_VIEWPORT forces the RecordCard/TaskBoardCard layout; the
 * default (desktop) viewport exercises the Table/desktop-card layout.
 */

const MOBILE_VIEWPORT = { width: 390, height: 844 };

const PAST_DUE_DATE = new Date("2020-01-06T00:00:00.000Z");

/**
 * Each task's own createdAt is strictly before its own completedAt
 * (a valid chronology — created, then later completed), and the two
 * are deliberately DIFFERENT instants so each field's own expected
 * local calendar date can be independently asserted: a single shared
 * timestamp would only prove the expected string appears somewhere in
 * the row, never that the Created cell and the Completed cell each
 * show their own correct value. For every one of the three timezones
 * this file covers, at least one of these three tasks' own
 * createdAt/completedAt resolve to genuinely different local calendar
 * days (confirmed by direct computation against America/Los_Angeles,
 * Asia/Bangkok, and Asia/Tokyo).
 */
const BOUNDARY_TIMESTAMPS = [
  { label: "Early", createdIso: "2026-01-06T00:30:00.000Z", completedIso: "2026-01-06T16:30:00.000Z" },
  { label: "Mid", createdIso: "2026-01-06T16:30:00.000Z", completedIso: "2026-01-06T23:30:00.000Z" },
  { label: "Late", createdIso: "2026-01-06T23:30:00.000Z", completedIso: "2026-01-07T08:30:00.000Z" },
] as const;

function expectedLocalDate(iso: string, timeZone: string): string {
  return new Date(iso).toLocaleDateString("en-US", { timeZone });
}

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
 * Registers both listeners and returns a `dispose()` that removes
 * exactly these two, so a second call after a reload never accumulates
 * listeners on the same long-lived `page` object.
 */
function watchForHydrationProblems(page: Page): {
  consoleMessages: { type: string; text: string }[];
  pageErrors: string[];
  dispose: () => void;
} {
  const consoleMessages: { type: string; text: string }[] = [];
  const pageErrors: string[] = [];
  const onConsole = (msg: { type(): string; text(): string }) => consoleMessages.push({ type: msg.type(), text: msg.text() });
  const onPageError = (err: Error) => pageErrors.push(err.message);
  page.on("console", onConsole);
  page.on("pageerror", onPageError);
  return {
    consoleMessages,
    pageErrors,
    dispose: () => {
      page.off("console", onConsole);
      page.off("pageerror", onPageError);
    },
  };
}

function assertNoHydrationProblems(consoleMessages: { type: string; text: string }[], pageErrors: string[]): void {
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

/**
 * Both the Table row and the RecordCard/TaskBoardCard mobile variant
 * exist in the DOM simultaneously (one `display:none` by breakpoint,
 * never removed) — this resolves the correct ambiguous match to the
 * one actually rendered at the current viewport, verifying its
 * identity via a real `isVisible()` check rather than trusting
 * `.first()` to happen to pick the right one.
 */
async function visibleMatch(locator: Locator): Promise<Locator> {
  await expect(async () => {
    const count = await locator.count();
    let found = false;
    for (let i = 0; i < count; i++) {
      if (await locator.nth(i).isVisible()) {
        found = true;
        break;
      }
    }
    expect(found).toBe(true);
  }).toPass({ timeout: 10_000 });

  const count = await locator.count();
  for (let i = 0; i < count; i++) {
    const candidate = locator.nth(i);
    if (await candidate.isVisible()) return candidate;
  }
  throw new Error(`No visible match among ${count} candidate(s) for locator`);
}

/**
 * Independently asserts one field's exact expected text, scoped to
 * that field alone — the desktop table's own column index, or the
 * mobile RecordCard's own labeled field — never the row/card's whole
 * text (which would also match an identical string that happens to
 * appear in a different field). Reused for both the null-state dash
 * checks and the Created/Completed date checks below, so the
 * desktop-cell-index-vs-mobile-field-label branch exists in one place.
 */
async function expectFieldText(
  row: Locator,
  viewport: "desktop" | "mobile",
  desktopCellIndex: number,
  mobileFieldLabel: string,
  expected: string,
): Promise<void> {
  if (viewport === "desktop") {
    await expect(row.getByRole("cell").nth(desktopCellIndex)).toHaveText(expected);
  } else {
    await expect(row.getByText(mobileFieldLabel, { exact: true }).locator("..")).toContainText(expected);
  }
}

let fixtures: TestFixtures;
let overdueTaskId: string;
let noDueDateTaskId: string;
const boundaryTaskIds: string[] = [];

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

  // Valid chronological history: createdAt strictly precedes
  // completedAt (completed sometime after creation, never before),
  // status DONE — a real, valid task state.
  for (const { label, createdIso, completedIso } of BOUNDARY_TIMESTAMPS) {
    const created = await dbQuery<{ id: string }>("task", "create", {
      data: {
        title: `Hydration Fix Boundary ${label}`,
        projectId: fixtures.project.id,
        organizationId: fixtures.orgA.id,
        status: "DONE",
        priority: "MEDIUM",
        createdAt: new Date(createdIso),
        completedAt: new Date(completedIso),
      },
    });
    boundaryTaskIds.push(created.id);
  }
});

test.afterAll(async () => {
  await dbQuery("task", "deleteMany", { where: { id: { in: [overdueTaskId, noDueDateTaskId, ...boundaryTaskIds] } } });
  await cleanupTestData(fixtures);
});

for (const { label, locale, timezoneId } of [
  { label: "America/Los_Angeles (UTC-8) + ru-RU browser locale", locale: "ru-RU", timezoneId: "America/Los_Angeles" },
  { label: "Asia/Bangkok (UTC+7) + de-DE browser locale", locale: "de-DE", timezoneId: "Asia/Bangkok" },
  { label: "Asia/Tokyo (UTC+9) + en-US browser locale", locale: "en-US", timezoneId: "Asia/Tokyo" },
] as const) {
  test.describe(`Tasks list hydration — ${label}`, () => {
    test.use({ locale, timezoneId });

    test.beforeEach(async ({ context, baseURL }) => {
      await actAsStaff(context, baseURL!, fixtures.owner, fixtures.orgA.id);
    });

    for (const viewport of ["desktop", "mobile"] as const) {
      test(`List view (${viewport}): loads cleanly, no hydration mismatch, correct calendar days, empty states scoped correctly, selection/navigation remain usable, after both direct navigation and reload`, async ({ page }) => {
        if (viewport === "mobile") await page.setViewportSize(MOBILE_VIEWPORT);
        const rowRole = viewport === "desktop" ? "row" : "listitem";

        const watch = watchForHydrationProblems(page);
        await page.goto("/tasks");

        const overdueRowCandidates = page.getByRole(rowRole).filter({ hasText: "Hydration Fix Overdue Task" });
        const overdueRow = await visibleMatch(overdueRowCandidates);
        await expect(overdueRow).toBeVisible();
        // Date-only dueDate never drifts — unaffected by this slice's
        // timestamp fix, re-verified here on the actually-visible layout.
        await expect(overdueRow).toContainText(PAST_DUE_DATE.toLocaleDateString("en-US", { timeZone: "UTC" }));
        await expect(overdueRow).toContainText("Overdue");
        await expect(overdueRow.getByText("Todo", { exact: true })).toBeVisible();
        await expect(overdueRow.getByText("High", { exact: true })).toBeVisible();

        // Empty states scoped to the actual field, not an arbitrary
        // dash elsewhere in the row (the Assignee column is also empty
        // on this fixture and would otherwise satisfy a looser check).
        const noDueDateRowCandidates = page.getByRole(rowRole).filter({ hasText: "Hydration Fix No Due Date Task" });
        const noDueDateRow = await visibleMatch(noDueDateRowCandidates);
        // Column order: [checkbox, Title, Project, Client, Assignee,
        // Status, Priority, Due date, Completed, Created, Actions].
        // exact: true (mobile) — this fixture's own title ("Hydration
        // Fix No Due Date Task") itself contains the substring "Due
        // Date", which a non-exact match would also match.
        await expectFieldText(noDueDateRow, viewport, 7, "Due date", "—");
        await expectFieldText(noDueDateRow, viewport, 8, "Completed", "—");

        // The confirmed timestamp defect: each boundary task's own
        // Created and Completed fields — deliberately distinct
        // instants (see BOUNDARY_TIMESTAMPS) — independently asserted
        // against their own real viewer-local calendar date, computed
        // from the forced browser timezone, never derived from the
        // page's own rendered text. A single shared-timestamp check
        // here would only prove the expected string appears somewhere
        // in the row, not that each field renders its own correct
        // value.
        for (const { label: tsLabel, createdIso, completedIso } of BOUNDARY_TIMESTAMPS) {
          const boundaryRowCandidates = page.getByRole(rowRole).filter({ hasText: `Hydration Fix Boundary ${tsLabel}` });
          const boundaryRow = await visibleMatch(boundaryRowCandidates);
          await expectFieldText(boundaryRow, viewport, 9, "Created", expectedLocalDate(createdIso, timezoneId));
          await expectFieldText(boundaryRow, viewport, 8, "Completed", expectedLocalDate(completedIso, timezoneId));
        }

        // Hydration completion proof: checking the checkbox alone is
        // not enough — the real bulk-action toolbar must actually
        // appear, with the expected selected count, proving the
        // application's own React state (not just a native input) is
        // live.
        await overdueRow.getByRole("checkbox").check();
        await expect(page.getByText("1 selected", { exact: true })).toBeVisible();

        assertNoHydrationProblems(watch.consoleMessages, watch.pageErrors);
        watch.dispose();

        // Navigation remains functional.
        await overdueRow.getByRole("link", { name: "Edit" }).click();
        await expect(page).toHaveURL(new RegExp(`/tasks/${overdueTaskId}/edit`));
        await page.goBack();

        // Reload: a fresh watcher (no accumulation from the one above).
        const watchAfterReload = watchForHydrationProblems(page);
        await page.reload();
        if (viewport === "mobile") await page.setViewportSize(MOBILE_VIEWPORT);

        for (const { label: tsLabel, createdIso, completedIso } of BOUNDARY_TIMESTAMPS) {
          const boundaryRowCandidates = page.getByRole(rowRole).filter({ hasText: `Hydration Fix Boundary ${tsLabel}` });
          const boundaryRow = await visibleMatch(boundaryRowCandidates);
          await expectFieldText(boundaryRow, viewport, 9, "Created", expectedLocalDate(createdIso, timezoneId));
          await expectFieldText(boundaryRow, viewport, 8, "Completed", expectedLocalDate(completedIso, timezoneId));
        }
        const reloadedOverdueRow = await visibleMatch(page.getByRole(rowRole).filter({ hasText: "Hydration Fix Overdue Task" }));
        await reloadedOverdueRow.getByRole("checkbox").check();
        await expect(page.getByText("1 selected", { exact: true })).toBeVisible();

        assertNoHydrationProblems(watchAfterReload.consoleMessages, watchAfterReload.pageErrors);
        watchAfterReload.dispose();
      });
    }

    for (const viewport of ["desktop", "mobile"] as const) {
      test(`Board view (${viewport}): loads cleanly, no hydration mismatch, correct calendar day, confirmed via a real non-mutating interaction, after both direct navigation and reload`, async ({ page }) => {
        if (viewport === "mobile") await page.setViewportSize(MOBILE_VIEWPORT);

        const watch = watchForHydrationProblems(page);
        await page.goto("/tasks?view=board");

        // TaskBoardCard's own JSX nests the title <p> two levels under
        // its card root <div> (see task-board-card.tsx); going up from
        // the exact, visible title text resolves the one real card
        // root unambiguously, unlike filtering generic <div>s by text
        // (which also matches every ancestor wrapper).
        const cardTitle = await visibleMatch(page.getByText("Hydration Fix Overdue Task", { exact: true }));
        const card = cardTitle.locator("../..");
        await expect(card).toBeVisible();
        await expect(card).toContainText(PAST_DUE_DATE.toLocaleDateString("en-US", { timeZone: "UTC" }));

        // Hydration completion proof for the Board view: SSR-visible
        // text alone proves nothing (it renders before any JS runs).
        // Opening the real Quick Log dialog requires a mounted ref
        // callback (dialogRef.current?.open()) — a genuine, non-
        // mutating, React-driven interaction — then closing it via
        // Cancel, never submitting a real time entry.
        await card.getByRole("button", { name: "Log time" }).click();
        await expect(page.getByRole("heading", { name: /Log time — Hydration Fix Overdue Task/ })).toBeVisible();
        await page.getByRole("button", { name: "Cancel" }).click();
        await expect(page.getByRole("heading", { name: /Log time — Hydration Fix Overdue Task/ })).toBeHidden();

        assertNoHydrationProblems(watch.consoleMessages, watch.pageErrors);
        watch.dispose();

        const watchAfterReload = watchForHydrationProblems(page);
        await page.reload();
        if (viewport === "mobile") await page.setViewportSize(MOBILE_VIEWPORT);
        const reloadedCardTitle = await visibleMatch(page.getByText("Hydration Fix Overdue Task", { exact: true }));
        const reloadedCard = reloadedCardTitle.locator("../..");
        await expect(reloadedCard).toBeVisible();
        await reloadedCard.getByRole("button", { name: "Log time" }).click();
        await expect(page.getByRole("heading", { name: /Log time — Hydration Fix Overdue Task/ })).toBeVisible();
        await page.getByRole("button", { name: "Cancel" }).click();

        assertNoHydrationProblems(watchAfterReload.consoleMessages, watchAfterReload.pageErrors);
        watchAfterReload.dispose();
      });
    }
  });
}
