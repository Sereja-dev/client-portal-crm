import { test, expect, type BrowserContext, type Page, type Locator } from "@playwright/test";
import { seedE2EFixtures, cleanupTestData, dbQuery, expectNoHorizontalPageOverflow, type TestFixtures } from "./fixtures";
import { injectTestSession } from "../support/e2e-session";

/**
 * F1.2A/F1.2B — the Client Hub's own Quotes tab had the identical
 * semantic inconsistency already fixed for Invoices (F1.1): a DRAFT
 * quote's secondary date must show when it was actually created
 * ("Created", quote.createdAt), never its still-editable document
 * issueDate under an unconditional "Issued" label, and the raw,
 * unpinned `toLocaleDateString()` call could both roll the calendar
 * day back under a negative-UTC-offset server process and mix digit
 * order under an unpinned ambient locale. The fix introduced one new,
 * genuinely client-rendered piece — QuoteCreatedDate — mirroring
 * InvoiceCreatedDate's own useSyncExternalStore hydration-safety idiom
 * (see invoice-document-date-hydration.spec.ts's own identical
 * rationale and BOUNDARY_TIMESTAMPS reasoning, reused verbatim here).
 *
 * Also covers the separate, orthogonal archive-visibility fix: an
 * archived Quote must render a text-only "Archived" indicator beside
 * its number, without ever replacing its own lifecycle status badge.
 */

const MOBILE_VIEWPORT = { width: 390, height: 844 };

const BOUNDARY_TIMESTAMPS = [
  { label: "Early", iso: "2026-01-06T00:30:00.000Z" },
  { label: "Late", iso: "2026-01-06T23:30:00.000Z" },
] as const;

const SENT_ISSUE_DATE = new Date("2026-08-21T00:00:00.000Z");

function expectedLocalCreatedDate(iso: string, timeZone: string): string {
  return new Date(iso).toLocaleDateString("en-US", { timeZone });
}

function issueDateText(): string {
  return SENT_ISSUE_DATE.toLocaleDateString("en-US", { timeZone: "UTC" });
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

async function resolveSingleVisibleRow(page: Page, hasText: string): Promise<Locator> {
  const rowCandidates = page.getByRole("row").filter({ hasText });
  const listCandidates = page.getByRole("listitem").filter({ hasText });

  await expect(async () => {
    const visibles = await collectVisible();
    expect(visibles).toHaveLength(1);
  }).toPass({ timeout: 10_000 });

  const visibles = await collectVisible();
  if (visibles.length !== 1) throw new Error(`Expected exactly one visible match for "${hasText}", found ${visibles.length}`);
  return visibles[0];

  async function collectVisible(): Promise<Locator[]> {
    const found: Locator[] = [];
    const rowCount = await rowCandidates.count();
    for (let i = 0; i < rowCount; i++) if (await rowCandidates.nth(i).isVisible()) found.push(rowCandidates.nth(i));
    const listCount = await listCandidates.count();
    for (let i = 0; i < listCount; i++) if (await listCandidates.nth(i).isVisible()) found.push(listCandidates.nth(i));
    return found;
  }
}

async function assertRowLayoutIsReadable(page: Page, row: Locator): Promise<void> {
  const viewportSize = page.viewportSize();
  const rowBox = await row.boundingBox();
  expect(rowBox, "row has a bounding box").not.toBeNull();
  if (rowBox && viewportSize) {
    expect(rowBox.x).toBeGreaterThanOrEqual(0);
    expect(rowBox.x + rowBox.width).toBeLessThanOrEqual(viewportSize.width + 1);
  }

  const spans = row.locator("span, p, div").filter({ hasNotText: /^$/ });
  const count = await spans.count();
  for (let i = 0; i < count; i++) {
    const el = spans.nth(i);
    if (!(await el.isVisible())) continue;
    const text = (await el.innerText()).trim();
    if (!text) continue;
    const box = await el.boundingBox();
    if (box) {
      expect(box.width, `"${text}" has non-zero width`).toBeGreaterThan(0);
      expect(box.height, `"${text}" has non-zero height`).toBeGreaterThan(0);
    }
  }
}

let fixtures: TestFixtures;
const draftQuoteIds: string[] = [];
let sentQuoteId: string;
let archivedQuoteId: string;
const draftQuoteNumbers: Record<string, string> = {};
let sentQuoteNumber: string;
let archivedQuoteNumber: string;

test.beforeAll(async () => {
  fixtures = await seedE2EFixtures();
  sentQuoteNumber = `E2E-QDOCDATE-SENT-${fixtures.runId}`;
  archivedQuoteNumber = `E2E-QDOCDATE-ARCHIVED-${fixtures.runId}`;

  for (const { label, iso } of BOUNDARY_TIMESTAMPS) {
    const quoteNumber = `E2E-QDOCDATE-DRAFT-${label}-${fixtures.runId}`;
    draftQuoteNumbers[label] = quoteNumber;
    const draft = await dbQuery<{ id: string }>("quote", "create", {
      data: {
        number: quoteNumber,
        status: "DRAFT",
        subtotal: "10.00",
        discountAmount: "0.00",
        taxAmount: "0.00",
        total: "10.00",
        organizationId: fixtures.orgA.id,
        createdByUserId: fixtures.owner.id,
        clientId: fixtures.clientA.id,
        createdAt: new Date(iso),
        // A deliberately different document date — if the component
        // ever regresses to showing issueDate for a DRAFT, this would
        // surface a date no assertion below expects.
        issueDate: new Date("2026-03-01T00:00:00.000Z"),
      },
    });
    draftQuoteIds.push(draft.id);
  }

  const sent = await dbQuery<{ id: string }>("quote", "create", {
    data: {
      number: sentQuoteNumber,
      status: "SENT",
      sentAt: new Date().toISOString(),
      validUntil: "2099-01-01T00:00:00.000Z",
      subtotal: "20.00",
      discountAmount: "0.00",
      taxAmount: "0.00",
      total: "20.00",
      organizationId: fixtures.orgA.id,
      createdByUserId: fixtures.owner.id,
      clientId: fixtures.clientA.id,
      issueDate: SENT_ISSUE_DATE,
    },
  });
  sentQuoteId = sent.id;

  const archived = await dbQuery<{ id: string }>("quote", "create", {
    data: {
      number: archivedQuoteNumber,
      status: "APPROVED",
      approvedAt: new Date().toISOString(),
      subtotal: "30.00",
      discountAmount: "0.00",
      taxAmount: "0.00",
      total: "30.00",
      organizationId: fixtures.orgA.id,
      createdByUserId: fixtures.owner.id,
      clientId: fixtures.clientA.id,
      issueDate: new Date("2026-04-01T00:00:00.000Z"),
      archivedAt: new Date("2026-05-01T00:00:00.000Z"),
    },
  });
  archivedQuoteId = archived.id;
});

test.afterAll(async () => {
  await dbQuery("quote", "deleteMany", { where: { id: { in: [...draftQuoteIds, sentQuoteId, archivedQuoteId] } } });
  await cleanupTestData(fixtures);
});

for (const { label: tzLabel, timezoneId } of [
  { label: "America/Los_Angeles", timezoneId: "America/Los_Angeles" },
  { label: "Asia/Bangkok", timezoneId: "Asia/Bangkok" },
  { label: "Asia/Tokyo", timezoneId: "Asia/Tokyo" },
] as const) {
  test.describe(`Client Hub Quotes document-date hydration — ${tzLabel}`, () => {
    test.use({ timezoneId, locale: "en-US" });

    test.beforeEach(async ({ context, baseURL }) => {
      await actAsStaff(context, baseURL!, fixtures.owner, fixtures.orgA.id);
    });

    for (const viewport of ["desktop", "mobile"] as const) {
      test(`Client Hub Quotes (${viewport}): correct Created/Issue date for both boundary timestamps, archive indicator, no hydration mismatch, stable across reload and client-side navigation`, async ({
        page,
      }) => {
        if (viewport === "mobile") await page.setViewportSize(MOBILE_VIEWPORT);

        async function assertAllRowsCorrect(): Promise<void> {
          for (const { label, iso } of BOUNDARY_TIMESTAMPS) {
            const draftRow = await resolveSingleVisibleRow(page, draftQuoteNumbers[label]);
            await expect(draftRow).toContainText("Created");
            await expect(draftRow).toContainText(expectedLocalCreatedDate(iso, timezoneId));
            await expect(draftRow).not.toContainText("Issue date");
            await expect(draftRow).not.toContainText("Archived");
            await assertRowLayoutIsReadable(page, draftRow);
          }

          const sentRow = await resolveSingleVisibleRow(page, sentQuoteNumber);
          await expect(sentRow).toContainText("Issue date");
          await expect(sentRow).toContainText(issueDateText());
          await expect(sentRow).not.toContainText("Archived");
          await assertRowLayoutIsReadable(page, sentRow);

          const archivedRow = await resolveSingleVisibleRow(page, archivedQuoteNumber);
          await expect(archivedRow).toContainText("Archived");
          await expect(archivedRow).toContainText("Approved");
          await assertRowLayoutIsReadable(page, archivedRow);
        }

        const watch = watchForHydrationProblems(page);
        await page.goto(`/clients/${fixtures.clientA.id}?tab=quotes`);
        await assertAllRowsCorrect();
        await expectNoHorizontalPageOverflow(page);
        assertNoHydrationProblems(watch.consoleMessages, watch.pageErrors);
        watch.dispose();

        // Client-side navigation: away to Overview, then back to
        // Quotes — a fresh mount of the same client island, not a
        // full page reload.
        const watchAfterNav = watchForHydrationProblems(page);
        const nav = page.getByRole("navigation", { name: "Client profile sections" });
        await nav.getByRole("link", { name: "Overview" }).click();
        await page.waitForURL(/tab=overview/);
        await expect(page.getByText(sentQuoteNumber)).toHaveCount(0);

        await nav.getByRole("link", { name: "Quotes" }).click();
        await page.waitForURL(/tab=quotes/);
        if (viewport === "mobile") await page.setViewportSize(MOBILE_VIEWPORT);

        await assertAllRowsCorrect();
        assertNoHydrationProblems(watchAfterNav.consoleMessages, watchAfterNav.pageErrors);
        watchAfterNav.dispose();

        // Full reload: a fresh watcher (no accumulation from the ones above).
        const watchAfterReload = watchForHydrationProblems(page);
        await page.reload();
        if (viewport === "mobile") await page.setViewportSize(MOBILE_VIEWPORT);

        await assertAllRowsCorrect();
        await expectNoHorizontalPageOverflow(page);
        assertNoHydrationProblems(watchAfterReload.consoleMessages, watchAfterReload.pageErrors);
        watchAfterReload.dispose();
      });
    }
  });
}
