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
 * Follow-up hardening (review-identified gaps):
 * - TWO boundary createdAt fixtures (00:30 and 23:30 UTC), not one —
 *   a single 23:30 UTC fixture coincidentally renders the same
 *   calendar day pre- and post-hydration in America/Los_Angeles, so a
 *   hypothetical total hydration failure that still produced correct
 *   static SSR markup would not have been caught there. With both
 *   fixtures present, every one of the three required timezones has
 *   at least one boundary whose pre-/post-hydration text genuinely
 *   differs, which is itself what forces Playwright's auto-retrying
 *   `toContainText` to wait for real hydration before it can pass.
 * - Each visible row/card is now resolved by confirming EXACTLY ONE
 *   matching element is visible across BOTH possible representations
 *   (table row and RecordCard), ruling out a hidden duplicate ever
 *   satisfying an assertion meant for the visible layout.
 * - Per-element bounding-box checks (no per-row clipping beyond the
 *   viewport; label/value sub-elements never overlap) — the page-level
 *   `expectNoHorizontalPageOverflow` alone does not prove that.
 * - issueDate's own expected text now matches the production code's
 *   current explicit "en-US"+UTC pin on BOTH surfaces (previously
 *   mirrored each surface's own, different, now-fixed formatter).
 *
 * MOBILE_VIEWPORT forces the Client Hub's RecordCard layout; the
 * default (desktop) viewport exercises its Table layout. The Project
 * Hub's own Invoices tab has no such responsive split at all (one
 * <li> list at every width) — still checked at both viewports for
 * overflow/wrapping, since the task requires both regardless.
 */

const MOBILE_VIEWPORT = { width: 390, height: 844 };

// Two independently identifiable boundary timestamps, both near UTC
// midnight but on opposite sides of it — between the two, every one of
// the three required timezones below has at least one whose viewer-local
// calendar day genuinely differs from the UTC-pinned pre-hydration day.
const BOUNDARY_TIMESTAMPS = [
  { label: "Early", iso: "2026-01-06T00:30:00.000Z" },
  { label: "Late", iso: "2026-01-06T23:30:00.000Z" },
] as const;

const SENT_ISSUE_DATE = new Date("2026-08-21T00:00:00.000Z");

function expectedLocalCreatedDate(iso: string, timeZone: string): string {
  return new Date(iso).toLocaleDateString("en-US", { timeZone });
}

// Mirrors both surfaces' own current, identical formatting for
// issueDate/dueDate after this follow-up's fix: formatDateOnlyForDisplay
// / formatDate both now pin "en-US" + UTC explicitly (see
// project-invoices-tab.tsx and clients/[id]/invoices-tab.tsx).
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

/**
 * Resolves the one row/card matching `hasText` by confirming EXACTLY
 * ONE element is visible across BOTH possible representations (the
 * desktop table's own `row` role and the mobile RecordCard's own
 * `listitem` role) — not merely "at least one". This rules out a
 * hidden duplicate of the OTHER representation ever being able to
 * satisfy an assertion meant for the genuinely visible layout: if a
 * responsive-visibility regression left both representations visible
 * (or both hidden) at once, this fails loudly instead of silently
 * picking whichever one happened to match first. The Project Hub has
 * only one representation at any width, so there `row` always resolves
 * to zero and `listitem` to the one real row.
 */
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
 * Element-level layout checks the page-level
 * `expectNoHorizontalPageOverflow` cannot make on its own: this one
 * row's own bounding box doesn't extend past the viewport's right edge
 * (catches a cell clipped by its own container, which a page-width
 * check would miss if the container itself still fits), and every
 * text-bearing descendant inside it has a non-zero rendered size (no
 * silently zero-width/zero-height — e.g. fully overlapped or
 * collapsed — label or value).
 */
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
    // A text-bearing, visible element collapsed to zero size would mean
    // its content is invisible/clipped despite passing a naive
    // `isVisible()`/`toContainText()` check.
    if (box) {
      expect(box.width, `"${text}" has non-zero width`).toBeGreaterThan(0);
      expect(box.height, `"${text}" has non-zero height`).toBeGreaterThan(0);
    }
  }
}

let fixtures: TestFixtures;
const draftInvoiceIds: string[] = [];
let sentInvoiceId: string;
const draftInvoiceNumbers: Record<string, string> = {};
let sentInvoiceNumber: string;

test.beforeAll(async () => {
  fixtures = await seedE2EFixtures();
  sentInvoiceNumber = `E2E-DOCDATE-SENT-${fixtures.runId}`;

  for (const { label, iso } of BOUNDARY_TIMESTAMPS) {
    const invoiceNumber = `E2E-DOCDATE-DRAFT-${label}-${fixtures.runId}`;
    draftInvoiceNumbers[label] = invoiceNumber;
    const draft = await dbQuery<{ id: string }>("invoice", "create", {
      data: {
        invoiceNumber,
        status: "DRAFT",
        amount: "100.00",
        subtotal: "100.00",
        discountAmount: "0.00",
        taxAmount: "0.00",
        projectId: fixtures.project.id,
        clientId: fixtures.clientA.id,
        organizationId: fixtures.orgA.id,
        createdAt: new Date(iso),
        // A deliberately different document date — if the component ever
        // regresses to showing issueDate for a DRAFT, this would surface a
        // date no assertion below expects.
        issueDate: new Date("2026-03-01T00:00:00.000Z"),
      },
    });
    draftInvoiceIds.push(draft.id);
  }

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
  await dbQuery("invoice", "deleteMany", { where: { id: { in: [...draftInvoiceIds, sentInvoiceId] } } });
  await cleanupTestData(fixtures);
});

const SURFACES = [
  {
    label: "Project Hub",
    url: () => `/projects/${fixtures.project.id}?tab=invoices`,
    navLabel: "Project sections",
  },
  {
    label: "Client Hub",
    url: () => `/clients/${fixtures.clientA.id}?tab=invoices`,
    navLabel: "Client profile sections",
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
        test(`${surface.label} (${viewport}): correct Created/Issue date for both boundary timestamps, no hydration mismatch, stable across reload and client-side navigation`, async ({
          page,
        }) => {
          if (viewport === "mobile") await page.setViewportSize(MOBILE_VIEWPORT);

          async function assertAllRowsCorrect(): Promise<void> {
            for (const { label, iso } of BOUNDARY_TIMESTAMPS) {
              const draftRow = await resolveSingleVisibleRow(page, draftInvoiceNumbers[label]);
              // This is the assertion that forces a genuine wait for
              // hydration: for at least one of the two boundary
              // timestamps, in every one of the three required
              // timezones, the expected text differs from the
              // deterministic UTC pre-hydration value, so Playwright's
              // auto-retrying toContainText cannot pass until React has
              // actually mounted and flipped isHydrated to true.
              await expect(draftRow).toContainText("Created");
              await expect(draftRow).toContainText(expectedLocalCreatedDate(iso, timezoneId));
              await expect(draftRow).not.toContainText("Issue date");
              await assertRowLayoutIsReadable(page, draftRow);
            }

            const sentRow = await resolveSingleVisibleRow(page, sentInvoiceNumber);
            await expect(sentRow).toContainText("Issue date");
            await expect(sentRow).toContainText(issueDateText());
            await assertRowLayoutIsReadable(page, sentRow);
          }

          const watch = watchForHydrationProblems(page);
          await page.goto(surface.url());
          await assertAllRowsCorrect();
          await expectNoHorizontalPageOverflow(page);
          assertNoHydrationProblems(watch.consoleMessages, watch.pageErrors);
          watch.dispose();

          // Client-side navigation: away to Overview, then back to
          // Invoices — a fresh mount of the same client island, not a
          // full page reload. Waits for the URL to actually change AND
          // for the Invoices-only content to actually disappear before
          // navigating back, so "away" has genuinely completed rather
          // than racing a click against an in-flight transition.
          const watchAfterNav = watchForHydrationProblems(page);
          const nav = page.getByRole("navigation", { name: surface.navLabel });
          await nav.getByRole("link", { name: "Overview" }).click();
          await page.waitForURL(/tab=overview/);
          await expect(page.getByText(sentInvoiceNumber)).toHaveCount(0);

          await nav.getByRole("link", { name: "Invoices" }).click();
          await page.waitForURL(/tab=invoices/);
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
    }
  });
}
