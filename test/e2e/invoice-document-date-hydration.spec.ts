import { test, expect, type BrowserContext, type Page, type Locator } from "@playwright/test";
import { seedE2EFixtures, cleanupTestData, dbQuery, expectNoHorizontalPageOverflow, type TestFixtures } from "./fixtures";
import { injectTestSession } from "../support/e2e-session";

/**
 * Financial Consistency Slice F1.1 — a DRAFT invoice's secondary
 * date must show when it was actually created ("Created",
 * invoice.createdAt), never its still-editable document issueDate
 * under an "Issued"/"Issue date" label. The production fix introduced
 * one new, genuinely client-rendered piece — InvoiceCreatedDate — a
 * small "use client" island embedded inside the otherwise plain
 * Server Component Project Hub and Client Hub Invoices tabs, using the
 * identical useSyncExternalStore hydration-safety idiom already
 * established for Tasks (task-list-with-selection.tsx): a
 * deterministic UTC rendering before hydration (identical on the
 * server and the first client paint, so no React #418), then the
 * viewer's own real local calendar date once mounted.
 *
 * This suite proves that mechanism works in a real browser across
 * three real timezones, on both affected surfaces, at both desktop and
 * mobile widths — something no unit test (which only exercises the
 * pre-hydration server-render branch via renderToStaticMarkup) can
 * verify. issueDate itself is rendered entirely server-side on both
 * surfaces (no hydration involved at all) — its own calendar day is
 * asserted here to confirm it stays identical regardless of the
 * browser's timezone, never that it changes.
 *
 * MOBILE_VIEWPORT forces the Client Hub's RecordCard layout; the
 * default (desktop) viewport exercises its Table layout. The Project
 * Hub's own Invoices tab has no such responsive split at all (one
 * <li> list at every width) — still checked at both viewports for
 * overflow/wrapping, since the task requires both regardless.
 */

const MOBILE_VIEWPORT = { width: 390, height: 844 };

// Near UTC midnight — genuinely crosses into a different local calendar
// day for at least some of the three required timezones below.
const DRAFT_CREATED_AT = new Date("2026-01-06T23:30:00.000Z");
const SENT_ISSUE_DATE = new Date("2026-08-21T00:00:00.000Z");

function expectedLocalCreatedDate(timeZone: string): string {
  return DRAFT_CREATED_AT.toLocaleDateString("en-US", { timeZone });
}

// Mirrors project-invoices-tab.tsx's own unchanged formatDateOnlyForDisplay(issueDate)
// call: UTC-pinned, locale left as the server process's own ambient default.
function projectHubIssueDateText(): string {
  return SENT_ISSUE_DATE.toLocaleDateString(undefined, { timeZone: "UTC" });
}

// Mirrors invoices-tab.tsx's own unchanged, pre-existing formatDate(issueDate)
// call: no locale AND no timeZone pin — the server process's own ambient
// default for both. Pre-existing behavior, outside F1.1's scope.
function clientHubIssueDateText(): string {
  return SENT_ISSUE_DATE.toLocaleDateString();
}

async function actAsStaff(
  context: BrowserContext,
  baseURL: string,
  user: { id: string; email: string },
  organizationId: string,
): Promise<void> {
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

let fixtures: TestFixtures;
let draftInvoiceId: string;
let sentInvoiceId: string;
let draftInvoiceNumber: string;
let sentInvoiceNumber: string;

test.beforeAll(async () => {
  fixtures = await seedE2EFixtures();
  draftInvoiceNumber = `E2E-DOCDATE-DRAFT-${fixtures.runId}`;
  sentInvoiceNumber = `E2E-DOCDATE-SENT-${fixtures.runId}`;

  const draft = await dbQuery<{ id: string }>("invoice", "create", {
    data: {
      invoiceNumber: draftInvoiceNumber,
      status: "DRAFT",
      amount: "100.00",
      subtotal: "100.00",
      discountAmount: "0.00",
      taxAmount: "0.00",
      projectId: fixtures.project.id,
      clientId: fixtures.clientA.id,
      organizationId: fixtures.orgA.id,
      createdAt: DRAFT_CREATED_AT,
      // A deliberately different document date — if the component ever
      // regresses to showing issueDate for a DRAFT, this would surface a
      // date no assertion below expects.
      issueDate: new Date("2026-03-01T00:00:00.000Z"),
    },
  });
  draftInvoiceId = draft.id;

  const sent = await dbQuery<{ id: string }>("invoice", "create", {
    data: {
      invoiceNumber: sentInvoiceNumber,
      status: "SENT",
      amount: "200.00",
      subtotal: "200.00",
      discountAmount: "0.00",
      taxAmount: "0.00",
      projectId: fixtures.project.id,
      clientId: fixtures.clientA.id,
      organizationId: fixtures.orgA.id,
      issueDate: SENT_ISSUE_DATE,
    },
  });
  sentInvoiceId = sent.id;
});

test.afterAll(async () => {
  await dbQuery("invoice", "deleteMany", { where: { id: { in: [draftInvoiceId, sentInvoiceId] } } });
  await cleanupTestData(fixtures);
});

const SURFACES = [
  {
    label: "Project Hub",
    url: () => `/projects/${fixtures.project.id}?tab=invoices`,
    navLabel: "Project sections",
    hasResponsiveSplit: false,
  },
  {
    label: "Client Hub",
    url: () => `/clients/${fixtures.clientA.id}?tab=invoices`,
    navLabel: "Client profile sections",
    hasResponsiveSplit: true,
  },
] as const;

for (const { label: tzLabel, timezoneId } of [
  { label: "America/Los_Angeles", timezoneId: "America/Los_Angeles" },
  { label: "Asia/Bangkok", timezoneId: "Asia/Bangkok" },
  { label: "Asia/Tokyo", timezoneId: "Asia/Tokyo" },
] as const) {
  test.describe(`Invoice document-date hydration — ${tzLabel}`, () => {
    test.use({ timezoneId, locale: "en-US" });

    test.beforeEach(async ({ context, baseURL }) => {
      await actAsStaff(context, baseURL!, fixtures.owner, fixtures.orgA.id);
    });

    for (const surface of SURFACES) {
      for (const viewport of ["desktop", "mobile"] as const) {
        test(`${surface.label} (${viewport}): correct Created/Issue date, no hydration mismatch, stable across reload and client-side navigation`, async ({
          page,
        }) => {
          if (viewport === "mobile") await page.setViewportSize(MOBILE_VIEWPORT);
          const rowRole = !surface.hasResponsiveSplit ? "listitem" : viewport === "desktop" ? "row" : "listitem";

          const watch = watchForHydrationProblems(page);
          await page.goto(surface.url());

          const draftRow = await visibleMatch(page.getByRole(rowRole).filter({ hasText: draftInvoiceNumber }));
          await expect(draftRow).toContainText("Created");
          await expect(draftRow).toContainText(expectedLocalCreatedDate(timezoneId));
          await expect(draftRow).not.toContainText("Issue date");

          const sentRow = await visibleMatch(page.getByRole(rowRole).filter({ hasText: sentInvoiceNumber }));
          await expect(sentRow).toContainText("Issue date");
          const expectedIssueDateText = surface.label === "Project Hub" ? projectHubIssueDateText() : clientHubIssueDateText();
          await expect(sentRow).toContainText(expectedIssueDateText);

          await expectNoHorizontalPageOverflow(page);
          assertNoHydrationProblems(watch.consoleMessages, watch.pageErrors);
          watch.dispose();

          // Client-side navigation: away to Overview, then back to
          // Invoices — a fresh mount of the same client island, not a
          // full page reload.
          const watchAfterNav = watchForHydrationProblems(page);
          const nav = page.getByRole("navigation", { name: surface.navLabel });
          await nav.getByRole("link", { name: "Overview" }).click();
          await nav.getByRole("link", { name: "Invoices" }).click();
          if (viewport === "mobile") await page.setViewportSize(MOBILE_VIEWPORT);

          const draftRowAfterNav = await visibleMatch(page.getByRole(rowRole).filter({ hasText: draftInvoiceNumber }));
          await expect(draftRowAfterNav).toContainText(expectedLocalCreatedDate(timezoneId));
          assertNoHydrationProblems(watchAfterNav.consoleMessages, watchAfterNav.pageErrors);
          watchAfterNav.dispose();

          // Full reload: a fresh watcher (no accumulation from the ones above).
          const watchAfterReload = watchForHydrationProblems(page);
          await page.reload();
          if (viewport === "mobile") await page.setViewportSize(MOBILE_VIEWPORT);

          const draftRowAfterReload = await visibleMatch(page.getByRole(rowRole).filter({ hasText: draftInvoiceNumber }));
          await expect(draftRowAfterReload).toContainText(expectedLocalCreatedDate(timezoneId));
          const sentRowAfterReload = await visibleMatch(page.getByRole(rowRole).filter({ hasText: sentInvoiceNumber }));
          await expect(sentRowAfterReload).toContainText(expectedIssueDateText);

          await expectNoHorizontalPageOverflow(page);
          assertNoHydrationProblems(watchAfterReload.consoleMessages, watchAfterReload.pageErrors);
          watchAfterReload.dispose();
        });
      }
    }
  });
}
