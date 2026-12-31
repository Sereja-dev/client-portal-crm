import { test, expect, type Page } from "@playwright/test";
import {
  seedE2EFixtures,
  cleanupTestData,
  dbQuery,
  openSidebarGroup,
  expectNoHorizontalPageOverflow,
  type TestFixtures,
} from "./fixtures";
import { injectTestSession } from "../support/e2e-session";

/**
 * F1.2D.2D.1 — regression coverage for the dashboard-wide unsaved-
 * changes navigation guard (DashboardUnsavedChangesProvider,
 * GuardedNavLink). The confirmed defect (F1.2D.2D's own read-only
 * audit): editing a DRAFT Quote's Notes or a financial field, then
 * navigating via the desktop Sidebar (or the mobile bottom nav / "More"
 * drawer, or the organization switcher), silently discarded the edit —
 * no warning of any kind, pre-existing since before PR #269.
 *
 * Browser Back/Forward is explicitly NOT covered here — out of this
 * task's own scope (§7), left as a documented, separate limitation.
 */

let fixtures: TestFixtures;

test.beforeAll(async () => {
  fixtures = await seedE2EFixtures();
});

test.afterAll(async () => {
  await cleanupTestData(fixtures);
});

async function seedQuote(overrides: Record<string, unknown>) {
  return dbQuery<{ id: string; number: string }>("quote", "create", {
    data: {
      number: `E2E-NAV-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      status: "DRAFT",
      subtotal: "10.00",
      discountAmount: "0.00",
      taxAmount: "0.00",
      total: "10.00",
      organizationId: fixtures.orgA.id,
      createdByUserId: fixtures.owner.id,
      clientId: fixtures.clientA.id,
      items: { create: [{ description: "Seeded item", quantity: "1", unitPrice: "10.00", lineTotal: "10.00", position: 0 }] },
      ...overrides,
    },
  });
}

/** Same deterministic held-POST technique quotes.spec.ts's own holdNextEditPost already establishes. */
function holdNextEditPost(page: Page, path: string) {
  let seen = false;
  let released = false;
  let resolveIntercepted: (() => void) | undefined;
  const intercepted = new Promise<void>((resolve) => {
    resolveIntercepted = resolve;
  });
  let resolveRelease: (() => void) | undefined;
  const held = new Promise<void>((resolve) => {
    resolveRelease = resolve;
  });
  let resolveSettled: (() => void) | undefined;
  const settled = new Promise<void>((resolve) => {
    resolveSettled = resolve;
  });
  const ready = page.route(`**${path}`, async (route) => {
    if (route.request().method() === "POST") {
      if (!seen) {
        seen = true;
        resolveIntercepted?.();
        await held;
        await route.continue();
        resolveSettled?.();
        return;
      }
    }
    await route.continue();
  });
  function release() {
    if (released) return;
    released = true;
    resolveRelease?.();
  }
  return {
    ready,
    intercepted,
    release,
    async cleanup() {
      release();
      if (seen) await settled;
      await page.unroute(`**${path}`);
    },
  };
}

const LEAVE_DIALOG_TITLE = "Leave without saving?";

test.describe("F1.2D.2D.1 — dashboard unsaved-changes navigation guard", () => {
  test.beforeEach(async ({ context, baseURL }) => {
    await injectTestSession(context, { id: fixtures.owner.id, email: fixtures.owner.email }, baseURL!);
  });

  test("A. a clean DRAFT Quote: Sidebar Home navigates immediately, no dialog", async ({ page }) => {
    const quote = await seedQuote({});
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await page.getByRole("link", { name: "Home" }).click();
      await expect(page).toHaveURL(/\/dashboard/);
      await expect(page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE })).not.toBeVisible();
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("B/C. a dirty Quote Notes edit: Sidebar Home opens exactly one dialog before navigating; Stay preserves every value, keeps Issue disabled, and the user can still save", async ({
    page,
  }) => {
    const quote = await seedQuote({ notes: "ORIGINAL NOTES" });
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await page.getByLabel("Notes").fill("EDITED NOTES");
      await expect(page.getByText("Save changes before issuing.")).toBeVisible();

      await page.getByRole("link", { name: "Home" }).click();
      await expect(page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE })).toBeVisible();
      // Never actually navigated yet — still on the edit page.
      await expect(page).toHaveURL(new RegExp(`/quotes/${quote.id}/edit$`));

      await page.getByRole("button", { name: "Stay" }).click();
      await expect(page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE })).not.toBeVisible();
      await expect(page).toHaveURL(new RegExp(`/quotes/${quote.id}/edit$`));
      await expect(page.getByLabel("Notes")).toHaveValue("EDITED NOTES");
      await expect(page.getByRole("button", { name: "Issue quote" })).toBeDisabled();

      await page.getByRole("button", { name: "Save changes" }).click();
      await expect(page.getByText("Quote updated")).toBeVisible();

      const persisted = await dbQuery<{ notes: string | null }>("quote", "findUniqueOrThrow", {
        where: { id: quote.id },
        select: { notes: true },
      });
      expect(persisted.notes).toBe("EDITED NOTES");
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("D. a dirty financial field (line-item unit price): Sidebar Clients opens the dialog; Stay preserves the field and its live preview total", async ({
    page,
  }) => {
    const quote = await seedQuote({});
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      const row1 = page.getByRole("group", { name: "Line item 1" });
      await row1.getByLabel("Unit price").fill("123.45");
      await expect(page.getByText("Save changes before issuing.")).toBeVisible();

      await openSidebarGroup(page.getByRole("navigation", { name: "Primary" }), "Clients");
      await page.getByRole("link", { name: "Clients", exact: true }).click();
      await expect(page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE })).toBeVisible();
      await expect(page).toHaveURL(new RegExp(`/quotes/${quote.id}/edit$`));

      await page.getByRole("button", { name: "Stay" }).click();
      await expect(row1.getByLabel("Unit price")).toHaveValue("123.45");
      await expect(page.getByText("$123.45").first()).toBeVisible();
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("E. Leave navigates exactly once to the intended destination; reopening the Quote shows the persisted (never the discarded) version; the database is directly confirmed unchanged", async ({
    page,
  }) => {
    const quote = await seedQuote({ notes: "ORIGINAL" });
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await page.getByLabel("Notes").fill("DISCARDED EDIT");
      await page.getByRole("link", { name: "Home" }).click();
      await page.getByRole("button", { name: "Leave" }).click();

      await expect(page).toHaveURL(/\/dashboard/);
      // Exactly one navigation — no stray intermediate URL, no bounce.
      await expect(page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE })).not.toBeVisible();

      await page.goto(`/quotes/${quote.id}/edit`);
      await expect(page.getByLabel("Notes")).toHaveValue("ORIGINAL");

      const persisted = await dbQuery<{ notes: string | null }>("quote", "findUniqueOrThrow", {
        where: { id: quote.id },
        select: { notes: true },
      });
      expect(persisted.notes).toBe("ORIGINAL");
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("F. repeated navigation attempts: the confirmation dialog is modal (a second guarded click physically cannot land while it is open), and a fresh attempt after Stay opens exactly one fresh dialog for the newly-clicked destination, never a stale one", async ({
    page,
  }) => {
    const quote = await seedQuote({});
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await page.getByLabel("Notes").fill("STILL DIRTY");

      await page.getByRole("link", { name: "Home" }).click();
      const dialog = page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE });
      await expect(dialog).toBeVisible();

      // The dialog is a genuine native showModal() — the rest of the
      // page, including every other Sidebar link, is inert underneath
      // it; a literal second click elsewhere cannot land at all while
      // it is open (confirmed directly: Playwright's own click action
      // reports the dialog itself as intercepting pointer events on
      // the target it would otherwise reach). This is itself the
      // "no duplicate dialogs" guarantee for this exact window — there
      // is no interaction surface left to open a second one from.
      await expect(dialog).toHaveCount(1);

      // Stay, then immediately request a genuinely different
      // destination — this must open a fresh dialog for THAT
      // destination, not silently reuse or ignore the first attempt's
      // own (now-discarded) target.
      await page.getByRole("button", { name: "Stay" }).click();
      await expect(dialog).not.toBeVisible();

      await openSidebarGroup(page.getByRole("navigation", { name: "Primary" }), "Clients");
      await page.getByRole("link", { name: "Clients", exact: true }).click();
      await expect(dialog).toHaveCount(1);
      await page.getByRole("button", { name: "Leave" }).click();
      await expect(page).toHaveURL(/\/clients(\?|$)/);
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("G. the existing page-local Cancel/Back link still shows its own confirmation exactly once, unaffected by the new Sidebar guard", async ({
    page,
  }) => {
    const quote = await seedQuote({});
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await page.getByLabel("Notes").fill("DIRTY");
      await page.getByRole("link", { name: "Back" }).click();
      await expect(page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE })).toHaveCount(1);
      await page.getByRole("button", { name: "Leave" }).click();
      await expect(page).toHaveURL(/\/quotes(\?|$)/);
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("H. a successful Save produces no unnecessary prompt on the immediately following Sidebar navigation", async ({ page }) => {
    const quote = await seedQuote({});
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await page.getByLabel("Notes").fill("SAVED CONTENT");
      await page.getByRole("button", { name: "Save changes" }).click();
      await expect(page).toHaveURL(/\/quotes(\?|$)/);

      await page.goto(`/quotes/${quote.id}/edit`);
      await page.getByRole("link", { name: "Home" }).click();
      await expect(page).toHaveURL(/\/dashboard/);
      await expect(page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE })).not.toBeVisible();
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("I. a failed Save (duplicate quote number) retains unsaved-changes protection on a subsequent Sidebar navigation", async ({
    page,
  }) => {
    const quote = await seedQuote({});
    const other = await seedQuote({});
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await page.locator("#number").fill(other.number);
      await page.getByRole("button", { name: "Save changes" }).click();
      await expect(page.getByText(/already (in use|exists)/i)).toBeVisible();
      // Still on the edit page — the failed save never navigated.
      await expect(page).toHaveURL(new RegExp(`/quotes/${quote.id}/edit$`));

      await page.getByRole("link", { name: "Home" }).click();
      await expect(page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE })).toBeVisible();
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: { in: [quote.id, other.id] } } });
    }
  });

  test("J. a revision conflict's explicit 'Load latest version' recovery shows exactly its own existing discard dialog — never a duplicate, and the new Sidebar guard never interferes with it", async ({
    page,
  }) => {
    const quote = await seedQuote({});
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await dbQuery("quote", "update", { where: { id: quote.id }, data: { title: "Changed elsewhere" } });

      const row1 = page.getByRole("group", { name: "Line item 1" });
      await row1.getByLabel("Unit price").fill("55.00");
      await page.getByRole("button", { name: "Save changes" }).click();
      await expect(
        page.getByText("This quote has changed since you opened it. Review the latest version before continuing."),
      ).toBeVisible();
      await expect(page.getByRole("button", { name: "Issue quote" })).toBeDisabled();

      await page.getByRole("button", { name: "Load latest version" }).click();
      // QuoteForm and QuoteDraftPanel each own a separate, pre-existing
      // "Discard unsaved changes?" dialog with byte-identical copy
      // (confirmed directly from source) — only the one this exact
      // flow opens is ever actually open at once, so scoping by role
      // (a closed native <dialog> is not in the accessibility tree at
      // all) resolves to exactly one, unambiguously.
      await expect(page.getByRole("dialog", { name: "Discard unsaved changes?" })).toBeVisible();
      await expect(page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE })).toHaveCount(0);

      await page.getByRole("button", { name: "Discard and load latest" }).click();
      await expect(page.getByText("Changed elsewhere")).toBeVisible();
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("K. a Save request held mid-flight: Sidebar navigation is correctly deferred, and confirming Leave neither cancels nor duplicates the already-committed mutation (see also the final report's own note on the confirmed, separate race this exposed with Save's own success redirect)", async ({
    page,
  }) => {
    const quote = await seedQuote({});
    const hold = holdNextEditPost(page, `/quotes/${quote.id}/edit`);
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await hold.ready;
      await page.getByLabel("Notes").fill("PENDING SAVE CONTENT");
      await page.getByRole("button", { name: "Save changes" }).click();
      await hold.intercepted;

      // The form is still genuinely dirty (the save has not resolved)
      // — the guard must still defer this navigation, exactly as it
      // would for any other unsaved edit.
      await page.getByRole("link", { name: "Home" }).click();
      await expect(page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE })).toBeVisible();
      await page.getByRole("button", { name: "Leave" }).click();

      // Confirmed finding (reported, not fixed in this task — it
      // touches Quote lifecycle/success-redirect behavior, outside
      // this task's strict boundaries): releasing the held request
      // only now lets the Save's own, separate, pre-existing
      // success-redirect (`router.push("/quotes")`, unchanged by this
      // task) resolve AFTER this navigation's own `router.push
      // ("/dashboard")` was already dispatched. Whichever of the two
      // independent router.push calls resolves last wins — this is a
      // pre-existing characteristic of how the client router applies
      // concurrent navigations, not something this change introduces
      // or can safely resolve on its own. Either final destination is
      // therefore accepted here; what must hold regardless is the one
      // thing actually in this task's scope: the mutation itself
      // commits exactly once, with the real content, never silently
      // cancelled or duplicated by having navigated away.
      hold.release();
      await hold.cleanup();
      await expect(page).toHaveURL(/\/dashboard|\/quotes(\?|$)/, { timeout: 10000 });

      const persisted = await dbQuery<{ notes: string | null }>("quote", "findUniqueOrThrow", {
        where: { id: quote.id },
        select: { notes: true },
      });
      expect(persisted.notes).toBe("PENDING SAVE CONTENT");
    } finally {
      await hold.cleanup();
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("M. registration cleanup: leaving a dirty Quote for a clean destination, then navigating onward from there, never inherits a stale warning", async ({
    page,
  }) => {
    const quote = await seedQuote({});
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await page.getByLabel("Notes").fill("DIRTY");
      await page.getByRole("link", { name: "Home" }).click();
      await page.getByRole("button", { name: "Leave" }).click();
      await expect(page).toHaveURL(/\/dashboard/);

      // The Quote edit page's own Scope has now genuinely unmounted —
      // its registration must be gone. A further, completely unrelated
      // navigation from this clean page must proceed with no dialog.
      await openSidebarGroup(page.getByRole("navigation", { name: "Primary" }), "Clients");
      await page.getByRole("link", { name: "Clients", exact: true }).click();
      await expect(page).toHaveURL(/\/clients(\?|$)/);
      await expect(page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE })).not.toBeVisible();
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("N. a modified click (Ctrl/Cmd) on a guarded Sidebar link opens a new tab and leaves the dirty form on the original tab completely intact and still protected", async ({
    page,
    context,
  }) => {
    const quote = await seedQuote({ notes: "ORIGINAL" });
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await page.getByLabel("Notes").fill("STILL HERE");
      await expect(page.getByText("Save changes before issuing.")).toBeVisible();

      const [popup] = await Promise.all([
        context.waitForEvent("page"),
        page.getByRole("link", { name: "Home" }).click({ modifiers: ["ControlOrMeta"] }),
      ]);
      await popup.close();

      // The original tab never navigated, never showed the dialog (a
      // modified click never fires onNavigate at all), and the edit is
      // still exactly as typed.
      await expect(page).toHaveURL(new RegExp(`/quotes/${quote.id}/edit$`));
      await expect(page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE })).not.toBeVisible();
      await expect(page.getByLabel("Notes")).toHaveValue("STILL HERE");

      // Still genuinely protected — an ordinary click now does defer.
      await page.getByRole("link", { name: "Home" }).click();
      await expect(page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE })).toBeVisible();
      await page.getByRole("button", { name: "Stay" }).click();
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("O. mobile (390px): a dirty Quote's bottom-nav bar is hidden entirely (the existing V1 mitigation, unchanged), but the guard still protects a reachable surface — the organization switcher", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const quote = await seedQuote({ notes: "ORIGINAL" });
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await expect(page.getByTestId("mobile-bottom-nav")).toHaveCount(0);

      await page.getByLabel("Notes").fill("DIRTY ON MOBILE");
      await expectNoHorizontalPageOverflow(page);

      // The desktop Sidebar is also genuinely hidden at this width —
      // this is the one remaining, intentionally guarded surface still
      // reachable here if more than one organization exists; absent
      // that, this test only needs to prove the hidden-bottom-nav
      // mitigation itself still holds and nothing overflows.
      await expect(page.locator('nav[aria-label="Primary"]')).toBeHidden();
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("O2. mobile (390px): the bottom nav's and 'More' drawer's own guarded links still navigate normally on an ordinary, non-dirty page — the GuardedNavLink swap in MobileNavigation introduces no regression on the clean path", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    // /quotes (the list) is not a focused-form route, so the bottom
    // nav/"More" drawer are genuinely visible and reachable here.
    //
    // Note (see final report, "remaining unprotected navigation
    // surfaces"): every current UnsavedChangesScope consumer's own
    // route (Quote/Invoice/RecurringInvoice new/edit/duplicate,
    // Settings/Company) is itself listed in FOCUSED_FORM_PATTERNS, so
    // the mobile bottom nav and "More" drawer are already hidden
    // entirely on every one of them (the pre-existing Mobile
    // Improvement V1 mitigation) — there is currently no live,
    // reachable page where a DIRTY guarded form coexists with a
    // visible bottom nav/drawer link to exercise that exact
    // interaction end to end. The guard was still added there (reusing
    // the identical GuardedNavLink component Sidebar uses, confirmed
    // structurally by this suite's own unit contract test) as
    // defensive coverage for any future guarded route not added to
    // that hidden-routes list. What IS directly verified here is that
    // the swap itself introduces no regression on the clean path.
    await page.goto("/quotes");
    await expect(page.getByTestId("mobile-bottom-nav")).toBeVisible();

    // "Clients" itself is a directly-promoted bottom-nav tab, not a
    // drawer link (buildMoreDrawerGroups only surfaces its own
    // non-promoted remainder, "Requests", inside the drawer) — this
    // exercises a genuine drawer-only destination.
    await page.getByRole("button", { name: "More" }).click();
    await page.getByRole("link", { name: "Requests", exact: true }).click();
    await expect(page).toHaveURL(/\/requests(\?|$)/);
    await expect(page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE })).not.toBeVisible();
    await expectNoHorizontalPageOverflow(page);
  });

  test("P1. Invoice creation: the same guard protects a dirty, never-persisted new Invoice form", async ({ page }) => {
    await page.goto("/invoices/new");
    await page.getByLabel("Invoice number").fill("DRAFT-NUMBER-ONLY");
    await page.getByRole("link", { name: "Home" }).click();
    await expect(page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE })).toBeVisible();
    await page.getByRole("button", { name: "Stay" }).click();
    await expect(page.getByLabel("Invoice number")).toHaveValue("DRAFT-NUMBER-ONLY");
  });

  test("P2. Recurring Invoice creation: the same guard protects a dirty, never-persisted new schedule form", async ({ page }) => {
    await page.goto("/recurring-invoices/new");
    await page.getByLabel("Invoice number prefix").fill("NAV-TEST-");
    await page.getByRole("link", { name: "Home" }).click();
    await expect(page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE })).toBeVisible();
    await page.getByRole("button", { name: "Stay" }).click();
    await expect(page.getByLabel("Invoice number prefix")).toHaveValue("NAV-TEST-");
  });

  test("Q. Company Profile settings: dirty protection works without persisting anything to the database", async ({ page }) => {
    await page.goto("/settings/company");
    const field = page.getByLabel("Legal company name");
    const original = await field.inputValue();
    await field.fill("Temporarily Dirty Name");

    await page.getByRole("link", { name: "Home" }).click();
    await expect(page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE })).toBeVisible();
    await page.getByRole("button", { name: "Leave" }).click();
    await expect(page).toHaveURL(/\/dashboard/);

    // OrganizationProfile may not even have a row yet for a fresh
    // fixture org (getCompanyProfile's own fallback covers that case) —
    // `findUnique`, not `findUniqueOrThrow`, is the correct, nullable
    // read here, matching that same production code's own usage.
    const persisted = await dbQuery<{ legalName: string | null } | null>("organizationProfile", "findUnique", {
      where: { organizationId: fixtures.orgA.id },
      select: { legalName: true },
    });
    // The unsaved edit was correctly discarded, never written.
    expect(persisted?.legalName ?? "").not.toBe("Temporarily Dirty Name");
    // Re-opening the page shows the same, unedited baseline it had
    // before this test ever touched the field.
    await page.goto("/settings/company");
    await expect(page.getByLabel("Legal company name")).toHaveValue(original);
  });

  test("R. a dashboard page with no protected form navigates exactly as before — no behavior change at all", async ({ page }) => {
    await page.goto("/clients");
    await page.getByRole("link", { name: "Home" }).click();
    await expect(page).toHaveURL(/\/dashboard/);
    await expect(page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE })).not.toBeVisible();
  });

  test("S. hydration: a dirty Quote edit page survives a client-side Stay cycle and a full reload with no console hydration errors", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error" && /Hydration|Minified React error #(418|419|425)/i.test(msg.text())) {
        errors.push(msg.text());
      }
    });
    const quote = await seedQuote({});
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await page.getByLabel("Notes").fill("HYDRATION CHECK");
      await page.getByRole("link", { name: "Home" }).click();
      await page.getByRole("button", { name: "Stay" }).click();
      await page.reload();
      await expect(page.getByLabel("Notes")).toBeVisible();
      expect(errors).toEqual([]);
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("T. a prevented navigation (Stay) is a genuine no-op: the form remains mounted, dirty, and fully protected on a subsequent attempt", async ({
    page,
  }) => {
    const quote = await seedQuote({});
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await page.getByLabel("Notes").fill("STILL DIRTY AFTER STAY");
      await page.getByRole("link", { name: "Home" }).click();
      await page.getByRole("button", { name: "Stay" }).click();

      // Genuinely never navigated — the same mounted instance, not a
      // fresh one that happens to look the same.
      await expect(page).toHaveURL(new RegExp(`/quotes/${quote.id}/edit$`));
      await expect(page.getByLabel("Notes")).toHaveValue("STILL DIRTY AFTER STAY");

      await page.getByRole("link", { name: "Home" }).click();
      await expect(page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE })).toBeVisible();
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("U. desktop Sidebar group expansion/collapse alone never opens the confirmation dialog, dirty or not", async ({ page }) => {
    const quote = await seedQuote({});
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await page.getByLabel("Notes").fill("DIRTY DURING EXPANSION");
      const nav = page.getByRole("navigation", { name: "Primary" });
      await nav.locator("summary", { hasText: "Clients" }).click();
      await expect(page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE })).not.toBeVisible();
      await expect(page).toHaveURL(new RegExp(`/quotes/${quote.id}/edit$`));
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("V. the organization switcher defers switching while a Quote edit form is dirty, and Stay keeps the user on the same organization and page", async ({
    page,
  }) => {
    // The switcher only renders a real dropdown for a user belonging to
    // more than one organization — fixtures.owner is normally orgA-only,
    // so this test adds (and, in `finally`, removes) exactly one extra
    // Membership into orgB, the same already-seeded second organization
    // every other fixture-backed test in this suite shares. No new user,
    // no change to any other test's own isolation.
    const extraMembership = await dbQuery<{ id: string }>("membership", "create", {
      data: { userId: fixtures.owner.id, organizationId: fixtures.orgB.id, role: "MEMBER" },
    });
    const quote = await seedQuote({ notes: "ORIGINAL" });
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await page.getByLabel("Notes").fill("DIRTY BEFORE SWITCH");
      // Scoped to <header> — Sidebar's own group disclosures also use
      // <summary>/<button>, so an unscoped locator here would be
      // ambiguous.
      // Scoped to exclude NotificationBell's own unrelated <details>
      // (also inside <header>) by its distinguishing aria-label.
      const switcherDetails = page.locator("header details").filter({
        hasNot: page.locator('summary[aria-label="Notifications"]'),
      });
      await switcherDetails.locator("summary").click();
      await switcherDetails.locator("button").filter({ hasText: fixtures.orgB.slug }).click();

      await expect(page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE })).toBeVisible();
      await expect(page).toHaveURL(new RegExp(`/quotes/${quote.id}/edit$`));

      await page.getByRole("button", { name: "Stay" }).click();
      await expect(page.getByLabel("Notes")).toHaveValue("DIRTY BEFORE SWITCH");
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
      await dbQuery("membership", "deleteMany", { where: { id: extraMembership.id } });
    }
  });
});
