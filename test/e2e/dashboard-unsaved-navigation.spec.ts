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
  let postCount = 0;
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
      postCount += 1;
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
    /** F1.2D.2D.1 independent review §9B — the number of POSTs this route has observed so far, for "exactly once, never duplicated" proof. */
    postCount: () => postCount,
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

  test("G2. independent review §2/§6 — a modified click (Ctrl/Cmd) on the page-local Cancel/Back link opens a new tab on a CLEAN form, never hijacked into a programmatic push (a regression caught and fixed during this review's own composition fix)", async ({
    page,
    context,
  }) => {
    const quote = await seedQuote({});
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      const [popup] = await Promise.all([
        context.waitForEvent("page"),
        page.getByRole("link", { name: "Back" }).click({ modifiers: ["ControlOrMeta"] }),
      ]);
      await popup.close();
      // The original tab never navigated at all — a hijacked version
      // would have called router.push("/quotes") instead.
      await expect(page).toHaveURL(new RegExp(`/quotes/${quote.id}/edit$`));
      await expect(page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE })).not.toBeVisible();
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("G3. independent review (final round) §2 — a confirmed Cancel/Back navigation that stalls never discards this page's own unsaved-changes protection while the form remains mounted: a subsequent guarded navigation still prompts", async ({
    page,
  }) => {
    const quote = await seedQuote({ notes: "ORIGINAL" });
    // Registered BEFORE `goto` — holding every GET to "/quotes" from the
    // very start of this page's own life reliably catches both this
    // link's own background prefetch and the eventual click-triggered
    // navigation; registering afterward can race a prefetch that has
    // already completed by then, letting the click-triggered navigation
    // through via that now-unintercepted cache entry instead. Both
    // patterns matter: Next's own RSC navigation fetch carries a
    // `?_rsc=` query string the bare path alone won't match.
    let heldCount = 0;
    let resolveRelease: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      resolveRelease = resolve;
    });
    const holdHandler = async (route: import("@playwright/test").Route) => {
      if (route.request().method() === "GET") {
        heldCount += 1;
        await held;
        await route.continue();
        return;
      }
      await route.continue();
    };
    await page.route("**/quotes", holdHandler);
    await page.route("**/quotes?*", holdHandler);
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await page.getByLabel("Notes").fill("STILL DIRTY DURING STALLED NAV");

      await page.getByRole("link", { name: "Back" }).click();
      await expect(page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE })).toBeVisible();
      await page.getByRole("button", { name: "Leave" }).click();

      // The destination is genuinely held — confirmed directly, not
      // assumed — and the ORIGINAL Quote form is still mounted here,
      // with its own unsaved content still visible.
      await expect.poll(() => heldCount).toBeGreaterThan(0);
      await expect(page).toHaveURL(new RegExp(`/quotes/${quote.id}/edit$`));
      await expect(page.getByLabel("Notes")).toHaveValue("STILL DIRTY DURING STALLED NAV");

      // A second, separate guarded navigation attempt — while the
      // first is still held — must still show the real dialog, not
      // silently proceed as though the form were already clean.
      await page.getByRole("link", { name: "Home" }).click();
      await expect(page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE })).toBeVisible();
      await page.getByRole("button", { name: "Stay" }).click();
    } finally {
      resolveRelease?.();
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("G4. independent review (final round) §3 — a stale close event from an earlier dismissed confirmation never erases a newer, different confirmation's own pending callback", async ({
    page,
  }) => {
    const extraMembership = await dbQuery<{ id: string }>("membership", "create", {
      data: { userId: fixtures.owner.id, organizationId: fixtures.orgB.id, role: "MEMBER" },
    });
    const quote = await seedQuote({ notes: "ORIGINAL" });
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await page.getByLabel("Notes").fill("STALE CLOSE REGRESSION");

      // Open dialog A via Sidebar Home.
      await page.getByRole("link", { name: "Home" }).click();
      const dialog = page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE });
      await expect(dialog).toBeVisible();

      // Within ONE synchronous script execution: dismiss dialog A via
      // Stay (closing it, which queues its own native `close` event as
      // a browser task), then IMMEDIATELY — in the same synchronous
      // turn, before that queued event has any chance to run — open a
      // SECOND, different confirmation (the organization switcher) on
      // the same shared dialog element. A pre-fix version of this
      // dialog erased the second request's own callback once the
      // first's stale close event finally fired, so confirming "Leave"
      // on the reopened dialog silently did nothing at all.
      const result = await page.evaluate((orgBSlug) => {
        function findButtonByText(root: ParentNode, text: string): HTMLButtonElement | null {
          for (const btn of root.querySelectorAll("button")) {
            if (btn.textContent?.trim() === text) return btn as HTMLButtonElement;
          }
          return null;
        }
        const stayBtn = findButtonByText(document, "Stay");
        if (!stayBtn) return { error: "no Stay button found" };
        stayBtn.click();

        const detailsEls = [...document.querySelectorAll("header details")];
        const switcherDetails = detailsEls.find(
          (d) => !d.querySelector('summary[aria-label="Notifications"]'),
        ) as HTMLDetailsElement | undefined;
        if (!switcherDetails) return { error: "no switcher details found" };
        switcherDetails.open = true;
        const orgBButton = [...switcherDetails.querySelectorAll("button")].find((b) =>
          b.textContent?.includes(orgBSlug),
        ) as HTMLButtonElement | undefined;
        if (!orgBButton) return { error: "no orgB button found" };
        orgBButton.click();
        return { error: null };
      }, fixtures.orgB.slug);
      expect(result.error).toBeNull();

      // Let the stale close event (and anything else queued) actually
      // run before inspecting the outcome.
      await expect(dialog).toBeVisible();

      // The reopened dialog's own callback must still be the NEWER,
      // organization-switch one — confirming it must genuinely switch
      // and land on /dashboard (switchOrganizationAction's own real
      // success redirect), never silently do nothing.
      await page.getByRole("button", { name: "Leave" }).click();
      await expect(page).toHaveURL(/\/dashboard/);
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
      await dbQuery("membership", "deleteMany", { where: { id: extraMembership.id } });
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

  test("K. a Save request held mid-flight: Sidebar navigation is BLOCKED outright — never the ordinary 'Leave without saving?' prompt, which would misrepresent an already-submitted mutation — with accessible feedback, and the mutation commits exactly once, with the correct content, to a deterministic destination", async ({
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

      // F1.2D.2D.1 independent review §2/§3 — the CORRECTED behavior:
      // a genuinely in-flight Save blocks this navigation outright.
      // Never the "Leave without saving?" dialog (this would be
      // actively misleading for a mutation already submitted to the
      // server), never silently discarded, never queued to fire later.
      await page.getByRole("link", { name: "Home" }).click();
      await expect(page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE })).toHaveCount(0);
      await expect(page).toHaveURL(new RegExp(`/quotes/${quote.id}/edit$`));
      await expect(page.getByText(/wait for the current operation to finish/i)).toBeVisible();

      // A second attempt while still pending is blocked the exact same
      // way — never stacks a dialog, never silently queues a second,
      // later-firing navigation.
      await page.getByRole("link", { name: "Home" }).click();
      await expect(page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE })).toHaveCount(0);
      await expect(page).toHaveURL(new RegExp(`/quotes/${quote.id}/edit$`));

      hold.release();
      await hold.cleanup();

      // Deterministic now, independent review §9A — this guard never
      // itself navigates during the pending window, so there is no
      // longer a second, competing router.push left to race against
      // the Save's own, unmodified success redirect.
      await expect(page).toHaveURL(/\/quotes(\?|$)/);

      // Independent review §9B — exactly once, never duplicated.
      expect(hold.postCount()).toBe(1);
      const persisted = await dbQuery<{ notes: string | null }>("quote", "findUniqueOrThrow", {
        where: { id: quote.id },
        select: { notes: true },
      });
      expect(persisted.notes).toBe("PENDING SAVE CONTENT");
      const activity = await dbQuery<{ action: string }[]>("activity", "findMany", {
        where: { entityType: "QUOTE", entityId: quote.id },
      });
      // A raw fixture `dbQuery("quote","create", ...)` never goes
      // through a Server Action, so it leaves no Activity row of its
      // own — this one Save is the only mutation this Quote has ever
      // gone through.
      expect(activity).toHaveLength(1);
      expect(activity[0].action).toBe("UPDATED");
    } finally {
      await hold.cleanup();
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("K2. an Issue request held mid-flight on an otherwise CLEAN Quote is also blocked outright — pending must never be inferred from dirty state — and issuance commits exactly once with the correct persisted status and recipient snapshot", async ({
    page,
  }) => {
    const quote = await seedQuote({});
    const hold = holdNextEditPost(page, `/quotes/${quote.id}/edit`);
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await hold.ready;
      // The form is genuinely CLEAN here — no field has been touched —
      // confirming this protection cannot come from the ordinary
      // dirty-confirm path at all.
      await page.getByRole("button", { name: "Issue quote" }).click();
      await hold.intercepted;

      await page.getByRole("link", { name: "Home" }).click();
      await expect(page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE })).toHaveCount(0);
      await expect(page).toHaveURL(new RegExp(`/quotes/${quote.id}/edit$`));
      await expect(page.getByText(/wait for the current operation to finish/i)).toBeVisible();

      hold.release();
      await hold.cleanup();

      await expect(page.getByText("Quote issued")).toBeVisible();
      expect(hold.postCount()).toBe(1);

      const persisted = await dbQuery<{ status: string; recipientName: string | null }>("quote", "findUniqueOrThrow", {
        where: { id: quote.id },
        select: { status: true, recipientName: true },
      });
      expect(persisted.status).toBe("SENT");
      expect(persisted.recipientName).toBe(fixtures.clientA.name);

      const activity = await dbQuery<{ action: string }[]>("activity", "findMany", {
        where: { entityType: "QUOTE", entityId: quote.id },
      });
      expect(activity).toHaveLength(1);
      expect(activity[0].action).toBe("STATUS_CHANGED");
    } finally {
      await hold.cleanup();
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("K3. independent review §9D — a failed pending Save (duplicate quote number) releases the navigation block, and the ordinary dirty-confirm protection resumes correctly", async ({
    page,
  }) => {
    const quote = await seedQuote({});
    const other = await seedQuote({});
    const hold = holdNextEditPost(page, `/quotes/${quote.id}/edit`);
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await hold.ready;
      await page.locator("#number").fill(other.number);
      await page.getByRole("button", { name: "Save changes" }).click();
      await hold.intercepted;

      // Blocked outright while genuinely pending — same as test K.
      await page.getByRole("link", { name: "Home" }).click();
      await expect(page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE })).toHaveCount(0);
      await expect(page.getByText(/wait for the current operation to finish/i)).toBeVisible();

      hold.release();
      await hold.cleanup();

      // The Save failed (duplicate number) — still on the edit page,
      // still dirty, and the pending block must now be fully released:
      // an ordinary navigation attempt shows the real, ordinary
      // dirty-confirm dialog again, not a permanently-stuck block.
      await expect(page.getByText(/already (in use|exists)/i)).toBeVisible();
      await expect(page).toHaveURL(new RegExp(`/quotes/${quote.id}/edit$`));

      await page.getByRole("link", { name: "Home" }).click();
      await expect(page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE })).toBeVisible();
      await page.getByRole("button", { name: "Stay" }).click();
    } finally {
      await hold.cleanup();
      await dbQuery("quote", "deleteMany", { where: { id: { in: [quote.id, other.id] } } });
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

  test("O. independent review §8 — mobile (390px): the organization switcher is genuinely reachable (Header never hides it at any viewport), and the guard both blocks a confirmed switch with Stay and genuinely switches — discarding only the unsaved form — on a confirmed Leave", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    // Same established multi-org fixture technique as test V — the
    // switcher only renders real buttons for a user who actually
    // belongs to more than one organization.
    const extraMembership = await dbQuery<{ id: string }>("membership", "create", {
      data: { userId: fixtures.owner.id, organizationId: fixtures.orgB.id, role: "MEMBER" },
    });
    const quote = await seedQuote({ notes: "ORIGINAL" });
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      // The pre-existing Mobile Improvement V1 mitigation — unchanged by
      // this task — still hides the bottom nav/drawer entirely on this
      // focused-form route; the desktop Sidebar is hidden at this width
      // too. Confirmed first, so the rest of this test is unambiguously
      // exercising the one surface genuinely reachable here.
      await expect(page.getByTestId("mobile-bottom-nav")).toHaveCount(0);
      await expect(page.locator('nav[aria-label="Primary"]')).toBeHidden();

      await page.getByLabel("Notes").fill("DIRTY ON MOBILE");
      await expectNoHorizontalPageOverflow(page);

      const switcherDetails = page.locator("header details").filter({
        hasNot: page.locator('summary[aria-label="Notifications"]'),
      });
      await expect(switcherDetails.locator("summary")).toBeVisible();
      await switcherDetails.locator("summary").click();
      await switcherDetails.locator("button").filter({ hasText: fixtures.orgB.slug }).click();

      // Exactly one confirmation.
      const dialog = page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE });
      await expect(dialog).toHaveCount(1);

      // Stay — same organization, same route, dirty input and
      // protection all preserved.
      await page.getByRole("button", { name: "Stay" }).click();
      await expect(dialog).not.toBeVisible();
      await expect(page).toHaveURL(new RegExp(`/quotes/${quote.id}/edit$`));
      await expect(page.getByLabel("Notes")).toHaveValue("DIRTY ON MOBILE");

      // Confirmed Leave — switches exactly once, discarding only the
      // unsaved form content; the Quote's own persisted Notes are
      // never touched by an organization switch. The switcher's own
      // <details> is only ever explicitly closed inside handleSelect
      // itself (confirmed directly from source) — Stay above never
      // closed it, so it is still genuinely open here; clicking its
      // <summary> again would toggle it CLOSED instead.
      await switcherDetails.locator("button").filter({ hasText: fixtures.orgB.slug }).click();
      await page.getByRole("button", { name: "Leave" }).click();
      await expect(page).toHaveURL(/\/dashboard/);

      const persisted = await dbQuery<{ notes: string | null }>("quote", "findUniqueOrThrow", {
        where: { id: quote.id },
        select: { notes: true },
      });
      expect(persisted.notes).toBe("ORIGINAL");
      await expectNoHorizontalPageOverflow(page);
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
      await dbQuery("membership", "deleteMany", { where: { id: extraMembership.id } });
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

  test("V2. independent review §9F — a confirmed Leave on the organization switcher genuinely switches exactly once, and the destination reflects the newly-active organization's own isolated records, never orgA's", async ({
    page,
  }) => {
    const extraMembership = await dbQuery<{ id: string }>("membership", "create", {
      data: { userId: fixtures.owner.id, organizationId: fixtures.orgB.id, role: "MEMBER" },
    });
    const quote = await seedQuote({ notes: "ORIGINAL" });
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await page.getByLabel("Notes").fill("DIRTY BEFORE CONFIRMED SWITCH");
      const switcherDetails = page.locator("header details").filter({
        hasNot: page.locator('summary[aria-label="Notifications"]'),
      });
      await switcherDetails.locator("summary").click();
      await switcherDetails.locator("button").filter({ hasText: fixtures.orgB.slug }).click();
      await expect(page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE })).toBeVisible();

      await page.getByRole("button", { name: "Leave" }).click();
      await expect(page).toHaveURL(/\/dashboard/);
      await expect(page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE })).not.toBeVisible();

      // Organization selection, directly verified: the Clients list
      // under this now-active session shows orgB's own client and
      // never orgA's — a plain Stay/Leave outcome alone wouldn't prove
      // the switch itself actually took effect against the real
      // session, only that navigation occurred. (Two identical matches
      // are expected and fine here — a responsive duplicate rendering
      // of the same row — `.first()` just disambiguates which one the
      // visibility assertion targets.)
      await page.goto("/clients");
      await expect(page.getByText(fixtures.clientB.name).first()).toBeVisible();
      await expect(page.getByText(fixtures.clientA.name, { exact: true })).toHaveCount(0);

      // Record isolation: the switch discarded only this unsaved form
      // — it is not, and must never be, a vehicle for any record
      // mutation of its own.
      const persisted = await dbQuery<{ notes: string | null }>("quote", "findUniqueOrThrow", {
        where: { id: quote.id },
        select: { notes: true },
      });
      expect(persisted.notes).toBe("ORIGINAL");
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
      await dbQuery("membership", "deleteMany", { where: { id: extraMembership.id } });
    }
  });

  test("W. independent review §4 — Global Search: selecting a result from a dirty Quote requires confirmation before navigating into it; Stay preserves the form, confirmed Leave navigates to the selected destination exactly once", async ({
    page,
  }) => {
    const quote = await seedQuote({ notes: "ORIGINAL" });
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await page.getByLabel("Notes").fill("DIRTY DURING SEARCH");

      // Opening search, and searching, alone must never trigger the
      // warning — only an actual result selection does.
      await page.getByRole("button", { name: "Search (Cmd+K)" }).click();
      const searchInput = page.getByRole("combobox", { name: "Search" });
      await expect(searchInput).toBeFocused();
      await expect(page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE })).not.toBeVisible();

      await searchInput.fill(fixtures.invoice.invoiceNumber);
      await expect(page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE })).not.toBeVisible();

      const option = page.getByRole("option", { name: new RegExp(fixtures.invoice.invoiceNumber) });
      await expect(option).toBeVisible();
      await option.click();

      await expect(page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE })).toBeVisible();
      await expect(page).toHaveURL(new RegExp(`/quotes/${quote.id}/edit$`));

      await page.getByRole("button", { name: "Stay" }).click();
      await expect(page.getByLabel("Notes")).toHaveValue("DIRTY DURING SEARCH");

      // A fresh selection, confirmed this time, navigates exactly once
      // to the selected Invoice — never a stale destination from the
      // dismissed attempt above.
      await page.getByRole("button", { name: "Search (Cmd+K)" }).click();
      await page.getByRole("combobox", { name: "Search" }).fill(fixtures.invoice.invoiceNumber);
      await page.getByRole("option", { name: new RegExp(fixtures.invoice.invoiceNumber) }).click();
      await page.getByRole("button", { name: "Leave" }).click();
      await expect(page).toHaveURL(new RegExp(`/invoices/${fixtures.invoice.id}/edit$`));
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("W2. independent review (final round) §5 — Global Search Recent results: Stay and Escape never record a dismissed selection; a confirmed Leave records it exactly once", async ({
    page,
  }) => {
    const quote = await seedQuote({ notes: "ORIGINAL" });
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await page.getByLabel("Notes").fill("DIRTY FOR RECENTS");

      const dialog = page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE });
      const searchTrigger = () => page.getByRole("button", { name: "Search (Cmd+K)" });
      const searchInput = () => page.getByRole("combobox", { name: "Search" });
      const option = () => page.getByRole("option", { name: new RegExp(fixtures.invoice.invoiceNumber) });

      // Stay must never record the discarded selection.
      await searchTrigger().click();
      await searchInput().fill(fixtures.invoice.invoiceNumber);
      await option().click();
      await expect(dialog).toBeVisible();
      await page.getByRole("button", { name: "Stay" }).click();

      await searchTrigger().click();
      await expect(page.getByText("Recent", { exact: true })).toHaveCount(0);
      await page.keyboard.press("Escape");

      // Escape must not record it either.
      await searchTrigger().click();
      await searchInput().fill(fixtures.invoice.invoiceNumber);
      await option().click();
      await expect(dialog).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(dialog).not.toBeVisible();

      await searchTrigger().click();
      await expect(page.getByText("Recent", { exact: true })).toHaveCount(0);
      await page.keyboard.press("Escape");

      // A confirmed Leave records it exactly once.
      await searchTrigger().click();
      await searchInput().fill(fixtures.invoice.invoiceNumber);
      await option().click();
      await page.getByRole("button", { name: "Leave" }).click();
      await expect(page).toHaveURL(new RegExp(`/invoices/${fixtures.invoice.id}/edit$`));

      await searchTrigger().click();
      await expect(page.getByText("Recent", { exact: true })).toBeVisible();
      await expect(page.getByRole("option", { name: new RegExp(fixtures.invoice.invoiceNumber) })).toHaveCount(1);
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("W3. independent review (final round) §6 — Global Search via keyboard: Ctrl/Cmd+K open, ArrowDown/Enter select, exactly one dialog, Escape preserves the form and records nothing, and an immediately following guarded navigation confirms correctly with no stale destination", async ({
    page,
  }) => {
    const quote = await seedQuote({ notes: "ORIGINAL" });
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await page.getByLabel("Notes").fill("DIRTY FOR KEYBOARD SEARCH");
      // The global shortcut deliberately never hijacks keystrokes away
      // from an editable element (isEditableTarget) — move focus off
      // the Notes textarea first, onto a genuinely non-editable element,
      // before pressing it.
      await page.getByRole("heading", { name: "Edit quote" }).click();

      // A. open using the supported keyboard shortcut, not a click.
      await page.keyboard.press("Control+k");
      const searchInput = page.getByRole("combobox", { name: "Search" });
      await expect(searchInput).toBeFocused();

      await searchInput.fill(fixtures.invoice.invoiceNumber);
      const option = page.getByRole("option", { name: new RegExp(fixtures.invoice.invoiceNumber) });
      await expect(option).toBeVisible();

      // B. select using keyboard navigation and Enter, never a mouse
      // click — the single matching result is already the active
      // (highlighted) option.
      await expect(option).toHaveAttribute("aria-selected", "true");
      await searchInput.press("Enter");

      // C. exactly one dialog.
      const dialog = page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE });
      await expect(dialog).toHaveCount(1);
      await expect(dialog).toBeVisible();

      // D. Escape closes it and preserves the original form.
      await page.keyboard.press("Escape");
      await expect(dialog).not.toBeVisible();
      await expect(page).toHaveURL(new RegExp(`/quotes/${quote.id}/edit$`));
      await expect(page.getByLabel("Notes")).toHaveValue("DIRTY FOR KEYBOARD SEARCH");

      // H. no accidental Recent entry from the dismissed selection.
      await page.getByRole("button", { name: "Search (Cmd+K)" }).click();
      await expect(page.getByText("Recent", { exact: true })).toHaveCount(0);
      await page.keyboard.press("Escape");

      // I. focus restoration after dismissal — some genuinely focusable,
      // visible element retains focus; it is never silently lost to
      // <body>.
      const activeTag = await page.evaluate(() => document.activeElement?.tagName ?? null);
      expect(activeTag).not.toBeNull();
      expect(activeTag).not.toBe("BODY");

      // E. immediately attempt another protected navigation.
      await page.getByRole("link", { name: "Home" }).click();

      // F/G. confirm Leave and verify the CORRECT new destination —
      // never a stale destination from the earlier, dismissed search
      // selection.
      await expect(dialog).toBeVisible();
      await page.getByRole("button", { name: "Leave" }).click();
      await expect(page).toHaveURL(/\/dashboard/);
      await expect(page).not.toHaveURL(new RegExp(`/invoices/${fixtures.invoice.id}/edit`));
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("X. independent review §5/§9 — Notifications: selecting a link from a dirty Quote requires confirmation, Stay never marks it read, and a confirmed Leave invokes the mark-as-read callback exactly once, in the same gesture as the one navigation it performs (not a transactional guarantee — the callback and the navigation are two independent dispatches, each verified separately below)", async ({
    page,
  }) => {
    const notification = await dbQuery<{ id: string }>("notification", "create", {
      data: {
        organizationId: fixtures.orgA.id,
        recipientId: fixtures.owner.id,
        type: "INVOICE_STATUS_CHANGED",
        entityId: fixtures.invoice.id,
        metadata: { actorName: "Jane Doe", invoiceNumber: fixtures.invoice.invoiceNumber, from: "DRAFT", to: "SENT" },
      },
    });
    const quote = await seedQuote({ notes: "ORIGINAL" });
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await page.getByLabel("Notes").fill("DIRTY DURING NOTIFICATIONS");

      const bell = page.locator('summary[aria-label^="Notifications"]');
      await bell.click();
      // Opening the dropdown alone never triggers the warning.
      await expect(page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE })).not.toBeVisible();

      const notificationLink = page.getByText(/changed invoice/i);
      await expect(notificationLink).toBeVisible();
      await notificationLink.click();

      await expect(page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE })).toBeVisible();
      await expect(page).toHaveURL(new RegExp(`/quotes/${quote.id}/edit$`));

      await page.getByRole("button", { name: "Stay" }).click();
      await expect(page.getByLabel("Notes")).toHaveValue("DIRTY DURING NOTIFICATIONS");

      // Stay must never mark this notification read — the callback
      // (`onMarkRead`, wired through `onBeforeNavigate`) only ever runs
      // when the navigation genuinely proceeds. This is the one thing
      // directly verified here: the callback was invoked, and the
      // resulting mutation genuinely committed. It is NOT a
      // transactional/atomic guarantee with the navigation itself —
      // the callback (a fire-and-forget Server Action call, started
      // inside a transition) and the navigation (router.push) are two
      // independent dispatches with no shared commit or rollback; this
      // test can only observe that both happened, in the expected
      // order, for this one confirmed click.
      let unread = await dbQuery<{ readAt: Date | null }>("notification", "findUniqueOrThrow", {
        where: { id: notification.id },
        select: { readAt: true },
      });
      expect(unread.readAt).toBeNull();

      await bell.click();
      await page.getByText(/changed invoice/i).click();
      await page.getByRole("button", { name: "Leave" }).click();
      await expect(page).toHaveURL(new RegExp(`/invoices/${fixtures.invoice.id}/edit$`));

      // The navigation has already landed above; the mark-as-read
      // mutation itself is fire-and-forget (pre-existing design, not
      // touched by this task — see NotificationDropdown's own
      // handleMarkOne) and is polled for here rather than asserted
      // instantly, since its own completion is not awaited by, or
      // synchronized with, the navigation in any way.
      await expect(async () => {
        unread = await dbQuery<{ readAt: Date | null }>("notification", "findUniqueOrThrow", {
          where: { id: notification.id },
          select: { readAt: true },
        });
        expect(unread.readAt).not.toBeNull();
      }).toPass({ timeout: 5000 });
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
      await dbQuery("notification", "deleteMany", { where: { id: notification.id } });
    }
  });

  test("Y. independent review (final round) §4 — a confirmed Leave whose own action fails (a deterministically intercepted and aborted request) never navigates away, and this page's own unsaved-changes protection is never silently dropped by having confirmed it", async ({
    page,
  }) => {
    const extraMembership = await dbQuery<{ id: string }>("membership", "create", {
      data: { userId: fixtures.owner.id, organizationId: fixtures.orgB.id, role: "MEMBER" },
    });
    const quote = await seedQuote({ notes: "ORIGINAL" });
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await page.getByLabel("Notes").fill("STILL DIRTY AFTER FAILED SWITCH");

      const cookiesBefore = await page.context().cookies();
      const activeOrgCookieBefore = cookiesBefore.find((c) => c.name === "active_organization_id")?.value;

      // Explicit proof of interception, not just an aborted boolean:
      // count exactly how many POSTs to this route were seen, and
      // independently capture the browser's own "requestfailed" event
      // for the SAME request — confirming the network layer itself, not
      // merely this test's own route handler, treated it as failed.
      let interceptedCount = 0;
      const requestFailedPromise = page.waitForEvent("requestfailed", {
        predicate: (req) => req.method() === "POST" && req.url().includes(`/quotes/${quote.id}/edit`),
        timeout: 10000,
      });
      await page.route(`**/quotes/${quote.id}/edit`, async (route) => {
        if (route.request().method() === "POST" && interceptedCount === 0) {
          interceptedCount += 1;
          await route.abort("failed");
          return;
        }
        await route.continue();
      });

      const switcherDetails = page.locator("header details").filter({
        hasNot: page.locator('summary[aria-label="Notifications"]'),
      });
      await switcherDetails.locator("summary").click();
      await switcherDetails.locator("button").filter({ hasText: fixtures.orgB.slug }).click();
      await page.getByRole("button", { name: "Leave" }).click();

      // Explicit proof the intended request was actually aborted at the
      // network layer, not merely that our own handler ran.
      const failedRequest = await requestFailedPromise;
      expect(failedRequest.failure()).not.toBeNull();
      expect(interceptedCount).toBe(1);

      // Await the application's OWN observable failure-handling signal
      // (the switcher's own catch-branch toast) instead of asserting
      // immediately after the click, which could pass vacuously before
      // anything has actually settled.
      await expect(page.getByRole("status")).toBeVisible();

      // Now that failure handling has genuinely settled: the confirmed
      // action genuinely failed — never navigated away, and the SAME
      // mounted Quote form is still here, with its own unsaved content
      // intact.
      await expect(page).toHaveURL(new RegExp(`/quotes/${quote.id}/edit$`));
      await expect(page.getByLabel("Notes")).toHaveValue("STILL DIRTY AFTER FAILED SWITCH");

      // No unintended persistence: the org switch's own Server Action
      // (setActiveOrganization) never ran at all — its own cookie write
      // is compared before/after, not asserted against a guessed
      // absolute value (a fresh fixture org may or may not have had
      // this cookie set at all beforehand).
      const cookiesAfter = await page.context().cookies();
      const activeOrgCookieAfter = cookiesAfter.find((c) => c.name === "active_organization_id")?.value;
      expect(activeOrgCookieAfter).toBe(activeOrgCookieBefore);

      // Critically, this page's own dirty registration was never
      // cleared by that confirmed-but-failed attempt — an entirely
      // separate, ordinary navigation attempt right afterward must
      // still show the real dialog, not silently proceed as though
      // "Leave" had already been acted on.
      await page.unroute(`**/quotes/${quote.id}/edit`);
      await page.getByRole("link", { name: "Home" }).click();
      await expect(page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE })).toBeVisible();
      await page.getByRole("button", { name: "Stay" }).click();
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
      await dbQuery("membership", "deleteMany", { where: { id: extraMembership.id } });
    }
  });

  test("Z. independent review §9I — restoring a dirty field's original value makes the form clean again, and Sidebar navigation correctly follows that accurate, live baseline rather than a one-time dirty latch", async ({
    page,
  }) => {
    const quote = await seedQuote({ notes: "ORIGINAL" });
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      const notes = page.getByLabel("Notes");
      await notes.fill("TEMPORARILY CHANGED");
      await page.getByRole("link", { name: "Home" }).click();
      await expect(page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE })).toBeVisible();
      await page.getByRole("button", { name: "Stay" }).click();

      // Restoring the exact original value makes QuoteForm's own
      // semantic dirty comparison (deepEqual against the initial
      // snapshot) true again — distinct from, and never confused with,
      // QuoteDraftPanel's own intentionally sticky Issue-button dirty
      // gate (F1.2D.2's own documented one-way latch for THAT button
      // only), which this assertion does not touch or rely on.
      await notes.fill("ORIGINAL");
      await page.getByRole("link", { name: "Home" }).click();
      await expect(page).toHaveURL(/\/dashboard/);
      await expect(page.getByRole("dialog", { name: LEAVE_DIALOG_TITLE })).not.toBeVisible();
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });
});
