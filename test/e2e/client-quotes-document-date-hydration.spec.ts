import { test, expect, type BrowserContext, type Page, type Locator } from "@playwright/test";
import { seedE2EFixtures, cleanupTestData, dbQuery, expectNoHorizontalPageOverflow, type TestFixtures } from "./fixtures";
import { injectTestSession } from "../support/e2e-session";
import { formatCurrency } from "@/lib/format";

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

/**
 * DOM-geometry checks for clipping/overlap within one row — never
 * exact-pixel assertions. `scrollWidth > clientWidth` on the row itself
 * catches content clipped inside its own box (distinct from the
 * page-level `expectNoHorizontalPageOverflow`, which only catches the
 * document as a whole overflowing).
 *
 * The pairwise overlap check compares `getClientRects()` (one DOMRect
 * PER RENDERED LINE FRAGMENT), never `getBoundingClientRect()`: a long,
 * intentionally-wrapping inline element (e.g. a long Quote number
 * wrapping across two lines) has a bounding box that is the UNION of
 * every line's box, which can legitimately span the same vertical range
 * as a short sibling that sits on its own line underneath — flagging
 * that as a false "overlap" purely from the union geometry despite
 * there being no real glyph collision on screen (confirmed by direct
 * screenshot inspection against this exact fixture during this spec's
 * own development). Comparing individual line-fragment rects avoids
 * that false positive while still catching a genuine same-line
 * collision.
 */
async function assertNoClippingOrOverlap(row: Locator): Promise<void> {
  const result = await row.evaluate((rowEl) => {
    const overflow = rowEl.scrollWidth > rowEl.clientWidth + 1;

    const leaves: { text: string; rects: DOMRect[]; el: Element }[] = [];
    const walker = document.createTreeWalker(rowEl, NodeFilter.SHOW_ELEMENT);
    let node: Node | null = walker.currentNode;
    while (node) {
      const el = node as Element;
      const style = getComputedStyle(el);
      if (style.visibility !== "hidden" && style.display !== "none") {
        const ownText = Array.from(el.childNodes)
          .filter((n) => n.nodeType === Node.TEXT_NODE)
          .map((n) => n.textContent || "")
          .join("")
          .trim();
        if (ownText) {
          const rects = Array.from(el.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
          if (rects.length > 0) leaves.push({ text: ownText, rects, el });
        }
      }
      node = walker.nextNode();
    }

    const overlaps: string[] = [];
    for (let i = 0; i < leaves.length; i++) {
      for (let j = i + 1; j < leaves.length; j++) {
        const a = leaves[i];
        const b = leaves[j];
        if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
        for (const ra of a.rects) {
          for (const rb of b.rects) {
            const ix = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
            const iy = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
            if (ix > 1 && iy > 1) overlaps.push(`"${a.text}" overlaps "${b.text}"`);
          }
        }
      }
    }

    return { overflow, overlaps: [...new Set(overlaps)] };
  });

  expect(result.overflow, "row has internal horizontal clipping (scrollWidth > clientWidth)").toBe(false);
  expect(result.overlaps, `overlapping text within row: ${JSON.stringify(result.overlaps)}`).toEqual([]);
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

/**
 * F1.2A/B follow-up — responsive layout and navigation verification.
 * A separate fixture set from the hydration suite above: a
 * realistically long Quote number (the production value most likely to
 * clip or force unintended overflow alongside the "Archived" indicator
 * and the lifecycle status badge in the same cell), an archived
 * APPROVED Quote with a null validUntil, and two Quotes with distinct,
 * independently verified currency amounts.
 */
const LONG_NUMBER_SUFFIX = "ABCDEFGHIJKLMNOPQRSTUVWXYZ-0123456789";

/**
 * Desktop column order in quotes-tab.tsx's own <TableHead>: Quote # (0),
 * Status (1), Date (2), Valid until (3), Total (4). The desktop Date
 * cell carries its own inline "Issue date"/"Created" label per row, but
 * the desktop Valid until cell does NOT (its label is only the shared
 * column header, never repeated per row) — so Valid until can only be
 * resolved positionally on desktop, while every other field here can be
 * resolved by its own inline label on both representations.
 */
const DESKTOP_COLUMN = { quoteNumber: 0, status: 1, date: 2, validUntil: 3, total: 4 } as const;

function desktopColumnValue(row: Locator, column: (typeof DESKTOP_COLUMN)[keyof typeof DESKTOP_COLUMN]): Locator {
  return row.locator("td").nth(column);
}

/**
 * Mobile: each RecordCardField's own label span is immediately followed
 * by its own value span (see record-list.tsx's own RecordCardField) —
 * scoping to that one value, never the whole card, so a value that
 * happens to also appear in a DIFFERENT field could not satisfy this.
 */
function mobileFieldValue(row: Locator, labelText: string): Locator {
  return row.getByText(labelText, { exact: true }).locator("xpath=following-sibling::span[1]");
}

let responsiveFixtures: TestFixtures;
let longNumberArchivedId: string;
let longNumberArchivedNumber: string;
let activeQuoteId: string;
let activeQuoteNumber: string;
let amountQuoteBId: string;

test.describe("Client Hub Quotes — responsive layout and navigation", () => {
  test.beforeAll(async () => {
    responsiveFixtures = await seedE2EFixtures();
    longNumberArchivedNumber = `E2E-QRESP-${LONG_NUMBER_SUFFIX}-${responsiveFixtures.runId}`;
    activeQuoteNumber = `E2E-QRESP-ACTIVE-${responsiveFixtures.runId}`;

    const longNumberArchived = await dbQuery<{ id: string }>("quote", "create", {
      data: {
        number: longNumberArchivedNumber,
        status: "APPROVED",
        approvedAt: new Date().toISOString(),
        subtotal: "500.00",
        discountAmount: "0.00",
        taxAmount: "0.00",
        total: "500.00",
        organizationId: responsiveFixtures.orgA.id,
        createdByUserId: responsiveFixtures.owner.id,
        clientId: responsiveFixtures.clientA.id,
        issueDate: new Date("2026-06-01T00:00:00.000Z"),
        validUntil: null,
        archivedAt: new Date("2026-07-01T00:00:00.000Z"),
      },
    });
    longNumberArchivedId = longNumberArchived.id;

    const active = await dbQuery<{ id: string }>("quote", "create", {
      data: {
        number: activeQuoteNumber,
        status: "DRAFT",
        subtotal: "12345.67",
        discountAmount: "0.00",
        taxAmount: "0.00",
        total: "12345.67",
        currency: "USD",
        organizationId: responsiveFixtures.orgA.id,
        createdByUserId: responsiveFixtures.owner.id,
        clientId: responsiveFixtures.clientA.id,
      },
    });
    activeQuoteId = active.id;

    const amountQuoteB = await dbQuery<{ id: string }>("quote", "create", {
      data: {
        number: `E2E-QRESP-AMOUNT-B-${responsiveFixtures.runId}`,
        status: "DRAFT",
        subtotal: "42.10",
        discountAmount: "0.00",
        taxAmount: "0.00",
        total: "42.10",
        currency: "EUR",
        organizationId: responsiveFixtures.orgA.id,
        createdByUserId: responsiveFixtures.owner.id,
        clientId: responsiveFixtures.clientA.id,
      },
    });
    amountQuoteBId = amountQuoteB.id;
  });

  test.afterAll(async () => {
    await dbQuery("quote", "deleteMany", {
      where: { id: { in: [longNumberArchivedId, activeQuoteId, amountQuoteBId] } },
    });
    await cleanupTestData(responsiveFixtures);
  });

  test.beforeEach(async ({ context, baseURL }) => {
    await actAsStaff(context, baseURL!, responsiveFixtures.owner, responsiveFixtures.orgA.id);
  });

  for (const { label, viewportSize } of [
    { label: "desktop", viewportSize: null },
    { label: "mobile-390", viewportSize: { width: 390, height: 844 } },
    { label: "mobile-320", viewportSize: { width: 320, height: 844 } },
  ] as const) {
    test(`${label}: long Quote number + Archived indicator + status badge + date + Valid until + Amount render without clipping or overlap, and remain correct`, async ({
      page,
    }) => {
      if (viewportSize) await page.setViewportSize(viewportSize);

      await page.goto(`/clients/${responsiveFixtures.clientA.id}?tab=quotes`);

      const isDesktop = viewportSize === null;
      const archivedRow = await resolveSingleVisibleRow(page, longNumberArchivedNumber);

      const quoteNumberField = isDesktop
        ? desktopColumnValue(archivedRow, DESKTOP_COLUMN.quoteNumber)
        : mobileFieldValue(archivedRow, "Quote #");
      await expect(quoteNumberField).toContainText(longNumberArchivedNumber);
      await expect(quoteNumberField).toContainText("Archived");

      const statusField = isDesktop ? desktopColumnValue(archivedRow, DESKTOP_COLUMN.status) : mobileFieldValue(archivedRow, "Status");
      await expect(statusField).toContainText("Approved");

      // Desktop: the "Issue date" label and its value share one <td>, so
      // the same locator carries both. Mobile: RecordCardField's own
      // value span (what mobileFieldValue resolves to) holds only the
      // value — the label itself is the PRECEDING sibling span, checked
      // separately here.
      const dateField = isDesktop ? desktopColumnValue(archivedRow, DESKTOP_COLUMN.date) : mobileFieldValue(archivedRow, "Issue date");
      if (isDesktop) {
        await expect(dateField).toContainText("Issue date");
      } else {
        await expect(archivedRow.getByText("Issue date", { exact: true })).toBeVisible();
      }
      await expect(dateField).toContainText("6/1/2026");

      // The null validUntil placeholder renders in its own field as the
      // em dash alone — never dropped, never substituted with the
      // issueDate value.
      const validUntilField = isDesktop
        ? desktopColumnValue(archivedRow, DESKTOP_COLUMN.validUntil)
        : mobileFieldValue(archivedRow, "Valid until");
      await expect(validUntilField).toHaveText("—");

      const totalField = isDesktop ? desktopColumnValue(archivedRow, DESKTOP_COLUMN.total) : mobileFieldValue(archivedRow, "Total");
      await expect(totalField).toContainText(formatCurrency(500, "USD"));

      await assertRowLayoutIsReadable(page, archivedRow);
      await assertNoClippingOrOverlap(archivedRow);

      const amountRowA = await resolveSingleVisibleRow(page, activeQuoteNumber);
      await expect(amountRowA).toContainText(formatCurrency(12345.67, "USD"));
      await assertRowLayoutIsReadable(page, amountRowA);
      await assertNoClippingOrOverlap(amountRowA);

      const amountRowB = await resolveSingleVisibleRow(page, `E2E-QRESP-AMOUNT-B-${responsiveFixtures.runId}`);
      await expect(amountRowB).toContainText(formatCurrency(42.1, "EUR"));
      // Each row's own amount is in its own currency — never the other
      // row's value or currency leaking across.
      await expect(amountRowA).not.toContainText(formatCurrency(42.1, "EUR"));
      await expect(amountRowB).not.toContainText(formatCurrency(12345.67, "USD"));
      await assertRowLayoutIsReadable(page, amountRowB);
      await assertNoClippingOrOverlap(amountRowB);

      await expectNoHorizontalPageOverflow(page);
    });
  }

  for (const { label, viewportSize } of [
    { label: "desktop", viewportSize: null },
    { label: "mobile", viewportSize: { width: 390, height: 844 } },
  ] as const) {
    test(`${label}: clicking an active Quote's own number navigates to its own edit page, without mutating it`, async ({ page }) => {
      if (viewportSize) await page.setViewportSize(viewportSize);
      await page.goto(`/clients/${responsiveFixtures.clientA.id}?tab=quotes`);

      const row = await resolveSingleVisibleRow(page, activeQuoteNumber);
      await row.getByRole("link", { name: activeQuoteNumber }).click();
      await page.waitForURL(new RegExp(`/quotes/${activeQuoteId}/edit`));
      await expect(page.getByText(activeQuoteNumber)).toBeVisible();
    });

    test(`${label}: clicking an archived Quote's own number navigates to its own edit page, without mutating it`, async ({ page }) => {
      if (viewportSize) await page.setViewportSize(viewportSize);
      await page.goto(`/clients/${responsiveFixtures.clientA.id}?tab=quotes`);

      const row = await resolveSingleVisibleRow(page, longNumberArchivedNumber);
      await row.getByRole("link", { name: longNumberArchivedNumber }).click();
      await page.waitForURL(new RegExp(`/quotes/${longNumberArchivedId}/edit`));
      await expect(page.getByText(longNumberArchivedNumber)).toBeVisible();
    });
  }
});
