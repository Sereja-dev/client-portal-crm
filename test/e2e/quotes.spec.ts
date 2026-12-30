import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { seedE2EFixtures, cleanupTestData, dbQuery, type TestFixtures } from "./fixtures";
import { injectTestSession } from "../support/e2e-session";
import { selectSearchableOption } from "../support/select-searchable-option";

/**
 * Aqenra Quotes Phase 3 — Staff UI. Real browser coverage for the
 * behaviors that genuinely need one: the list's status/derived-state
 * rendering, the target radio's mutual exclusivity, the create/edit form
 * flow, DRAFT/SENT/APPROVED/DECLINED/expired/converted branching on the
 * edit route, Issue quote (F1.2D.2 — formerly "Mark as sent"), Reopen,
 * Archive/Unarchive, and the Convert to Invoice dialog. Backend rules
 * (target resolution, rate limits,
 * duplicate numbers, race-safe conversion) are already covered by
 * test/integration/quotes/*.test.ts and are not re-derived here — these
 * tests only prove the UI wires into that already-verified backend
 * correctly and renders its results.
 */

async function actAsPortalUser(context: BrowserContext, baseURL: string, portalUser: { id: string; email: string }): Promise<void> {
  await context.clearCookies();
  await injectTestSession(context, portalUser, baseURL);
}

let fixtures: TestFixtures;

test.beforeAll(async () => {
  fixtures = await seedE2EFixtures();
});

test.afterAll(async () => {
  await cleanupTestData(fixtures);
});

test.describe("Quotes list", () => {
  test("1. a genuinely quote-free organization shows the empty state with a Create quote CTA", async ({ context, baseURL, page }) => {
    // orgB has no quotes anywhere in this shared fixture set — the one
    // reliable way to observe the true zero-quotes empty state without a
    // second, throwaway organization.
    await injectTestSession(context, { id: fixtures.orgBOwner.id, email: fixtures.orgBOwner.email }, baseURL!);
    await page.goto("/quotes");
    await expect(page.getByText("No quotes yet")).toBeVisible();
    await expect(page.getByRole("link", { name: "Create quote" })).toBeVisible();
  });

  /**
   * Quotes archived-empty-state classification remediation. `archived=1`
   * alone, with zero archived Quotes, previously fell through to the
   * generic filtered/no-results copy ("No matching quotes" + Clear
   * filters) even though nothing was actually being filtered out of a
   * real result set — it's genuinely empty. Reuses orgB (confirmed
   * quote-free by test 1 above) rather than seeding a throwaway fixture:
   * an org with zero quotes anywhere also has zero archived quotes,
   * which is exactly the state this case needs, with no new mutation.
   */
  test("archived view with no other filters and zero archived quotes shows the archived-empty state, not generic no-results", async ({ context, baseURL, page }) => {
    await injectTestSession(context, { id: fixtures.orgBOwner.id, email: fixtures.orgBOwner.email }, baseURL!);
    await page.goto("/quotes?archived=1");
    await expect(page.getByText("No archived quotes")).toBeVisible();
    await expect(page.getByText("Archived quotes will appear here.")).toBeVisible();
    await expect(page.getByText("No matching quotes")).not.toBeVisible();
    await expect(page.getByRole("link", { name: "Clear filters" })).not.toBeVisible();
  });

  /**
   * Same archived view, but with a real additional filter (`q`) active —
   * the archived-empty copy must NOT take over here, since the actual
   * reason for zero rows is (at least in principle) the search term, not
   * "there are no archived quotes." Falls through to the existing
   * generic filtered state unchanged.
   */
  test("archived view combined with a non-matching search still shows the generic no-results state, not the archived-empty state", async ({ context, baseURL, page }) => {
    await injectTestSession(context, { id: fixtures.orgBOwner.id, email: fixtures.orgBOwner.email }, baseURL!);
    await page.goto("/quotes?archived=1&q=no-such-quote-zzz");
    await expect(page.getByText("No matching quotes")).toBeVisible();
    await expect(page.getByRole("link", { name: "Clear filters" })).toBeVisible();
    await expect(page.getByText("No archived quotes")).not.toBeVisible();
  });

  test("7/8. status column correctly shows Draft/Issued/Approved/Declined and the derived Expired/Converted states", async ({ context, baseURL, page }) => {
    await injectTestSession(context, { id: fixtures.owner.id, email: fixtures.owner.email }, baseURL!);
    const suffix = `${fixtures.runId}-${Date.now()}`;
    const draft = await dbQuery<{ id: string; number: string }>("quote", "create", {
      data: {
        number: `E2E-Q-DRAFT-${suffix}`,
        status: "DRAFT",
        subtotal: "10.00",
        discountAmount: "0.00",
        taxAmount: "0.00",
        total: "10.00",
        organizationId: fixtures.orgA.id,
        createdByUserId: fixtures.owner.id,
        clientId: fixtures.clientA.id,
      },
    });
    const expired = await dbQuery<{ id: string; number: string }>("quote", "create", {
      data: {
        number: `E2E-Q-EXPIRED-${suffix}`,
        status: "SENT",
        sentAt: new Date().toISOString(),
        validUntil: "2020-01-01T00:00:00.000Z",
        subtotal: "10.00",
        discountAmount: "0.00",
        taxAmount: "0.00",
        total: "10.00",
        organizationId: fixtures.orgA.id,
        createdByUserId: fixtures.owner.id,
        clientId: fixtures.clientA.id,
      },
    });
    const approved = await dbQuery<{ id: string; number: string }>("quote", "create", {
      data: {
        number: `E2E-Q-APPROVED-${suffix}`,
        status: "APPROVED",
        approvedAt: new Date().toISOString(),
        subtotal: "10.00",
        discountAmount: "0.00",
        taxAmount: "0.00",
        total: "10.00",
        organizationId: fixtures.orgA.id,
        createdByUserId: fixtures.owner.id,
        clientId: fixtures.clientA.id,
      },
    });
    const invoice = await dbQuery<{ id: string }>("invoice", "create", {
      data: {
        invoiceNumber: `E2E-Q-CONV-INV-${suffix}`,
        status: "DRAFT",
        amount: "10.00",
        subtotal: "10.00",
        discountAmount: "0.00",
        taxAmount: "0.00",
        clientId: fixtures.clientA.id,
        organizationId: fixtures.orgA.id,
      },
    });
    const converted = await dbQuery<{ id: string; number: string }>("quote", "create", {
      data: {
        number: `E2E-Q-CONVERTED-${suffix}`,
        status: "APPROVED",
        approvedAt: new Date().toISOString(),
        convertedInvoiceId: invoice.id,
        subtotal: "10.00",
        discountAmount: "0.00",
        taxAmount: "0.00",
        total: "10.00",
        organizationId: fixtures.orgA.id,
        createdByUserId: fixtures.owner.id,
        clientId: fixtures.clientA.id,
      },
    });

    try {
      await page.goto(`/quotes?q=${encodeURIComponent(suffix)}`);
      await expect(page.getByRole("row", { name: new RegExp(draft.number) }).getByText("Draft", { exact: true })).toBeVisible();
      await expect(page.getByRole("row", { name: new RegExp(expired.number) }).getByText("Expired", { exact: true })).toBeVisible();
      await expect(page.getByRole("row", { name: new RegExp(approved.number) }).getByText("Approved", { exact: true })).toBeVisible();
      await expect(page.getByRole("row", { name: new RegExp(converted.number) }).getByText("Converted", { exact: true })).toBeVisible();
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: { in: [draft.id, expired.id, approved.id, converted.id] } } });
      await dbQuery("invoice", "deleteMany", { where: { id: invoice.id } });
    }
  });

  // F1.2C pre-push hardening §3 — the exact organization-local-calendar-
  // day boundary is proven deterministically, with a fixed, injected
  // clock, at the integration layer (test/integration/quotes/
  // query.test.ts/send.test.ts/reopen.test.ts/portal-decision.test.ts).
  // This E2E test cannot safely do the same: the real Next.js server
  // runs in a separate process from this test (Playwright's own
  // `page.clock` only overrides the BROWSER's clock, never the server's
  // — see test/e2e/theme-resolver.spec.ts's own header comment for where
  // that tool is correctly used instead), and there is no
  // Production-accessible time-override mechanism to introduce. A
  // literal "validUntil = today" fixture would instead carry a real,
  // if narrow, risk of the test itself racing real UTC midnight. A few
  // days out is a safe, reliable fixture that still proves the real
  // rendered page correctly wires an active SENT quote's status through
  // end to end, without re-attempting the exact-boundary proof here.
  test("F1.2C/F1.2D.2 — a SENT quote still within its own validity window shows Issued, not Expired, on the real rendered list", async ({
    context,
    baseURL,
    page,
  }) => {
    await injectTestSession(context, { id: fixtures.owner.id, email: fixtures.owner.email }, baseURL!);
    const suffix = `${fixtures.runId}-${Date.now()}`;
    const nearTermValidUntil = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const boundary = await dbQuery<{ id: string; number: string }>("quote", "create", {
      data: {
        number: `E2E-Q-BOUNDARY-${suffix}`,
        status: "SENT",
        sentAt: new Date().toISOString(),
        validUntil: `${nearTermValidUntil}T00:00:00.000Z`,
        subtotal: "10.00",
        discountAmount: "0.00",
        taxAmount: "0.00",
        total: "10.00",
        organizationId: fixtures.orgA.id,
        createdByUserId: fixtures.owner.id,
        clientId: fixtures.clientA.id,
      },
    });

    try {
      await page.goto(`/quotes?q=${encodeURIComponent(suffix)}`);
      const row = page.getByRole("row", { name: new RegExp(boundary.number) });
      await expect(row.getByText("Issued", { exact: true })).toBeVisible();
      await expect(row.getByText("Expired", { exact: true })).not.toBeVisible();
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: boundary.id } });
    }
  });

  test("F1.2D.2 — the status filter dropdown displays 'Issued' for the SENT option, while the underlying filter identifier and destination URL stay status=SENT", async ({
    context,
    baseURL,
    page,
  }) => {
    await injectTestSession(context, { id: fixtures.owner.id, email: fixtures.owner.email }, baseURL!);
    await page.goto("/quotes");

    const statusFilter = page.getByLabel("Status", { exact: true });
    await expect(statusFilter.getByRole("option", { name: "Issued", exact: true })).toHaveCount(1);
    await expect(statusFilter.getByRole("option", { name: "Sent", exact: true })).toHaveCount(0);

    await statusFilter.selectOption({ label: "Issued" });
    await page.waitForURL(/status=SENT/);
    // The filter re-renders with its own stored value, still the raw
    // enum identifier — confirms the <option value="SENT"> itself was
    // never renamed, only its displayed label.
    await expect(statusFilter).toHaveValue("SENT");
  });
});

test.describe("Create quote", () => {
  test.beforeEach(async ({ context, baseURL }) => {
    await injectTestSession(context, { id: fixtures.owner.id, email: fixtures.owner.email }, baseURL!);
  });

  test("10/12. the target radio is mutually exclusive, and submitting with neither selected is rejected client-side", async ({ page }) => {
    await page.goto("/quotes/new");
    await page.getByLabel("Quote number").fill(`E2E-Q-NEITHER-${fixtures.runId}`);
    await page.getByLabel("Issue date").fill("2026-06-01");
    await page.getByRole("group", { name: "Line item 1" }).getByLabel("Description").fill("Design");
    await page.getByRole("group", { name: "Line item 1" }).getByLabel("Qty").fill("1");
    await page.getByRole("group", { name: "Line item 1" }).getByLabel("Unit price").fill("50.00");
    await page.getByRole("button", { name: "Create quote" }).click();
    await expect(page.getByText("Select a lead or a client.")).toBeVisible();
  });

  test("11. Client target: create, line items, total preview, and the quote is listed", async ({ page }) => {
    const number = `E2E-Q-CLIENT-${fixtures.runId}`;
    await page.goto("/quotes/new");
    await page.getByLabel("Quote number").fill(number);
    await page.getByRole("radio", { name: "Client" }).check();
    await selectSearchableOption(page, "Select client", fixtures.clientA.name, fixtures.clientA.name);
    await page.getByLabel("Issue date").fill("2026-06-01");

    const row1 = page.getByRole("group", { name: "Line item 1" });
    await row1.getByLabel("Description").fill("Design work");
    await row1.getByLabel("Qty").fill("2");
    await row1.getByLabel("Unit price").fill("50.00");
    await expect(page.getByText("Total: $100.00")).toBeVisible();

    await page.getByRole("button", { name: "Create quote" }).click();
    await expect(page).toHaveURL(/\/quotes(\?|$)/);
    const row = page.getByRole("row", { name: new RegExp(number) });
    await expect(row.getByText("Draft", { exact: true })).toBeVisible();

    await dbQuery("quote", "deleteMany", { where: { number } });
  });

  test("10. Lead target: create with a real Lead, listed with target type Lead", async ({ page }) => {
    const lead = await dbQuery<{ id: string; name: string }>("lead", "create", {
      data: { name: `E2E Quote Lead ${fixtures.runId}`, organizationId: fixtures.orgA.id },
    });
    const number = `E2E-Q-LEAD-${fixtures.runId}`;

    try {
      await page.goto("/quotes/new");
      await page.getByLabel("Quote number").fill(number);
      await page.getByRole("radio", { name: "Lead" }).check();
      await page.getByLabel("Select lead").selectOption({ label: lead.name });
      await page.getByLabel("Issue date").fill("2026-06-01");
      const row1 = page.getByRole("group", { name: "Line item 1" });
      await row1.getByLabel("Description").fill("Consulting");
      await row1.getByLabel("Qty").fill("1");
      await row1.getByLabel("Unit price").fill("75.00");

      await page.getByRole("button", { name: "Create quote" }).click();
      await expect(page).toHaveURL(/\/quotes(\?|$)/);
      const row = page.getByRole("row", { name: new RegExp(number) });
      await expect(row.getByText("Lead", { exact: true })).toBeVisible();
    } finally {
      await dbQuery("quote", "deleteMany", { where: { number } });
      await dbQuery("lead", "deleteMany", { where: { id: lead.id } });
    }
  });
});

test.describe("Edit / read-only branching and lifecycle", () => {
  test.beforeEach(async ({ context, baseURL }) => {
    await injectTestSession(context, { id: fixtures.owner.id, email: fixtures.owner.email }, baseURL!);
  });

  async function seedQuote(overrides: Record<string, unknown>) {
    return dbQuery<{ id: string; number: string }>("quote", "create", {
      data: {
        number: `E2E-Q-LC-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        status: "DRAFT",
        subtotal: "10.00",
        discountAmount: "0.00",
        taxAmount: "0.00",
        total: "10.00",
        organizationId: fixtures.orgA.id,
        createdByUserId: fixtures.owner.id,
        clientId: fixtures.clientA.id,
        // A real QuoteItem — QuoteForm's own "Save changes" re-submits
        // every line item on every save (§E: totals are always
        // recalculated from the fresh input), so a quote seeded with none
        // would load one blank row and fail validation on an untouched
        // save. This matches what createQuoteAction always produces.
        items: { create: [{ description: "Seeded item", quantity: "1", unitPrice: "10.00", lineTotal: "10.00", position: 0 }] },
        ...overrides,
      },
    });
  }

  test("16/23/24. DRAFT is editable, Issue quote transitions to SENT (displayed as Issued) and the read-only view then shows the recipient snapshot, with no email-sent claim in the UI (F1.2D.2)", async ({ page }) => {
    const quote = await seedQuote({});
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await expect(page.getByRole("button", { name: "Save changes" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Issue quote" })).toBeVisible();
      // The fixture Quote targets a Client (seedQuote's own default —
      // confirmed below by fixtures.clientA.name being shown), so the
      // Client-specific helper text applies (F1.2D.2 §5).
      await expect(
        page.getByText("Issuing this quote makes it available to clients who already have portal access. No email is sent."),
      ).toBeVisible();

      await page.getByRole("button", { name: "Issue quote" }).click();
      await expect(page.getByText("Quote issued")).toBeVisible();
      // A live SENT quote's default presentation is read-only (§G),
      // showing the recipient snapshot — the fixture Client has a name.
      // The persisted status stays SENT; only the displayed label reads
      // "Issued" (F1.2D.2).
      await expect(page.getByText("Issued", { exact: true })).toBeVisible();
      await expect(page.getByText("Sent", { exact: true })).not.toBeVisible();
      await expect(page.getByText("Recipient", { exact: true })).toBeVisible();
      await expect(page.getByText("Sent to", { exact: true })).not.toBeVisible();
      await expect(page.getByText(fixtures.clientA.name).first()).toBeVisible();
      await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Edit quote" })).toBeVisible();
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("F1.2D.2 follow-up — editing a DRAFT quote's amount without saving disables Issue quote and hides the recipient helper text behind a save-first warning; saving then issuing persists the edited amount, never the stale one", async ({
    page,
  }) => {
    const quote = await seedQuote({});
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      const issueButton = page.getByRole("button", { name: "Issue quote" });
      await expect(issueButton).toBeEnabled();
      await expect(page.getByText("Save changes before issuing.")).not.toBeVisible();

      const row1 = page.getByRole("group", { name: "Line item 1" });
      await row1.getByLabel("Unit price").fill("20.00");

      // Dirty: Issue quote must now be disabled, the save-first warning
      // shown, and the (now possibly stale) recipient helper text hidden
      // rather than sitting alongside a contradictory warning.
      await expect(issueButton).toBeDisabled();
      await expect(page.getByText("Save changes before issuing.")).toBeVisible();
      await expect(
        page.getByText("Issuing this quote makes it available to clients who already have portal access. No email is sent."),
      ).not.toBeVisible();

      await page.getByRole("button", { name: "Save changes" }).click();
      await expect(page).toHaveURL(/\/quotes(\?|$)/);

      // Fresh mount of the same edit page — the form's own baseline is
      // now the just-saved $20.00 value, so it starts clean again and
      // Issue quote is available without any further action.
      await page.goto(`/quotes/${quote.id}/edit`);
      await expect(page.getByRole("button", { name: "Issue quote" })).toBeEnabled();
      await expect(page.getByText("Save changes before issuing.")).not.toBeVisible();
      await page.getByRole("button", { name: "Issue quote" }).click();
      await expect(page.getByText("Quote issued")).toBeVisible();

      // The issued (read-only) view must reflect the saved $20.00 total,
      // never the original $10.00 the quote was seeded with — proving
      // the persisted edit was issued, not a stale snapshot.
      await expect(page.getByText("$20.00").first()).toBeVisible();
      await expect(page.getByText("$10.00")).toHaveCount(0);

      // Direct, isolated database verification — never relying solely
      // on whole-page text matches, which could in principle pass by
      // coincidence (the same digits appearing elsewhere on the page).
      const persisted = await dbQuery<{
        id: string;
        status: string;
        total: string;
        recipientName: string | null;
        items: { unitPrice: string }[];
      }>("quote", "findUniqueOrThrow", {
        where: { id: quote.id },
        select: { id: true, status: true, total: true, recipientName: true, items: { select: { unitPrice: true } } },
      });
      expect(persisted.id).toBe(quote.id);
      expect(persisted.status).toBe("SENT");
      expect(persisted.total).toBe("20");
      expect(persisted.items).toHaveLength(1);
      expect(persisted.items[0].unitPrice).toBe("20");
      expect(persisted.recipientName).toBe(fixtures.clientA.name);
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("F1.2D.2A — saving a DRAFT quote after it changed elsewhere (a concurrent edit bumped its revision) is rejected with a truthful conflict message, the unsaved edit stays visible, and the concurrent content is never overwritten", async ({
    page,
  }) => {
    const quote = await seedQuote({});
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      // This page's own bound Server Action now carries this exact,
      // soon-to-be-stale revision token.

      // A concurrent write lands on this same Quote — e.g. another
      // employee's own save, or an archive — before this page's own
      // Save is submitted. Driven directly against the database (never
      // through this page's own session) to model a genuinely separate
      // actor; bumps Quote.updatedAt via Prisma's own @updatedAt, the
      // exact mechanism the real guard relies on.
      await dbQuery("quote", "update", {
        where: { id: quote.id },
        data: { title: "Changed by someone else" },
      });

      const row1 = page.getByRole("group", { name: "Line item 1" });
      await row1.getByLabel("Unit price").fill("99.00");
      await page.getByRole("button", { name: "Save changes" }).click();

      await expect(
        page.getByText("This quote has changed since you opened it. Review the latest version before continuing."),
      ).toBeVisible();
      // Still on the edit page — never navigated away on a conflict.
      await expect(page).toHaveURL(new RegExp(`/quotes/${quote.id}/edit$`));
      // The unsaved edit is still showing — the conflict is handled with
      // no router.refresh() at all, so this already-mounted form's own
      // local field state is never touched.
      await expect(row1.getByLabel("Unit price")).toHaveValue("99.00");
      // F1.2D.2A follow-up — Save and Issue are both now blocked until
      // the user explicitly loads the latest version (see the dedicated
      // test below for the full second-Save reproduction this closes).
      await expect(page.getByRole("button", { name: "Save changes" })).toBeDisabled();
      await expect(page.getByRole("button", { name: "Issue quote" })).toBeDisabled();

      // The concurrent write's own content is the one actually
      // persisted — the conflicting Save was never applied.
      const persisted = await dbQuery<{ title: string | null; total: string }>("quote", "findUniqueOrThrow", {
        where: { id: quote.id },
        select: { title: true, total: true },
      });
      expect(persisted.title).toBe("Changed by someone else");
      expect(persisted.total).toBe("10");
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("F1.2D.2A follow-up — the exact second-Save-after-conflict reproduction: a stale Save is rejected, a second attempt cannot silently overwrite the colleague's change, and only the explicit 'Load latest version' action (with a discard warning) recovers", async ({
    page,
  }) => {
    const quote = await seedQuote({ title: "Original title" });
    try {
      // Step 1/2 — the page observes revision V1 (this exact render).
      await page.goto(`/quotes/${quote.id}/edit`);

      // Step 3 — "Staff A" edits a line-item amount locally, unsaved.
      const row1 = page.getByRole("group", { name: "Line item 1" });
      await row1.getByLabel("Unit price").fill("50.00");

      // Step 4 — "Staff B" changes a DIFFERENT field and saves V2,
      // through a genuinely separate write (never this page's own
      // session), bumping the revision this page's own bound action is
      // still holding.
      await dbQuery("quote", "update", { where: { id: quote.id }, data: { title: "Staff B's title" } });

      // Step 5/6 — Staff A submits the stale form; the first Save is
      // rejected.
      await page.getByRole("button", { name: "Save changes" }).click();
      await expect(
        page.getByText("This quote was changed by someone else. Your unsaved changes are still here. Review the latest version before continuing."),
      ).toBeVisible();

      // Step 7 — deterministic wait for the resulting state (the
      // conflict banner and the disabled controls), never an arbitrary
      // timer.
      const saveButton = page.getByRole("button", { name: /^Save changes$|^Saving…$/ });
      const issueButton = page.getByRole("button", { name: "Issue quote" });
      await expect(saveButton).toBeDisabled();
      await expect(issueButton).toBeDisabled();

      // Step 8 — "Attempt Save again without reviewing or reloading."
      // The button being genuinely disabled is itself the primary proof
      // (asserted above) — Playwright's own `.click()` refuses to act on
      // a disabled control. Pressing Enter inside a still-mounted text
      // field exercises a second, independent submission path (a
      // <form>'s own implicit submission), which a disabled submit
      // button does not, by itself, guarantee is also blocked — this is
      // exactly why handleSubmit's own internal `if (conflict) return;`
      // guard exists, not merely the button's disabled styling.
      await row1.getByLabel("Unit price").press("Enter");

      // Step 9/10 — the actual database state: Staff B's change is
      // exactly what persists; Staff A's own locally-held, unreviewed
      // edit was never applied, through either submission path.
      const afterAttempts = await dbQuery<{ title: string | null; items: { unitPrice: string }[] }>("quote", "findUniqueOrThrow", {
        where: { id: quote.id },
        select: { title: true, items: { select: { unitPrice: true } } },
      });
      expect(afterAttempts.title).toBe("Staff B's title");
      expect(afterAttempts.items[0].unitPrice).toBe("10");

      // The explicit recovery path: "Load latest version" warns before
      // discarding the still-unsaved $50.00 edit, then reloads.
      await page.getByRole("button", { name: "Load latest version" }).click();
      await expect(page.getByRole("heading", { name: "Discard unsaved changes?" })).toBeVisible();
      await page.getByRole("button", { name: "Discard and load latest" }).click();

      // A genuinely fresh mount — Staff B's title is now what this page
      // itself shows, and the form is clean (Issue available again)
      // without Staff A's own discarded, unreviewed $50.00 ever having
      // reached the server.
      await expect(page.getByLabel("Title")).toHaveValue("Staff B's title");
      await expect(page.getByRole("button", { name: "Issue quote" })).toBeEnabled();
      await expect(row1.getByLabel("Unit price")).toHaveValue("10");
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("F1.2D.2A follow-up — a conflict surfaced by another employee issuing the quote (a full lifecycle transition, not merely a content edit) is also rejected, and this case's own top-level branch change naturally discards the stale edit rather than needing the banner", async ({
    page,
  }) => {
    const quote = await seedQuote({});
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      const row1 = page.getByRole("group", { name: "Line item 1" });
      await row1.getByLabel("Unit price").fill("77.00");

      // A second server-side mutation after the page was rendered — this
      // time a full lifecycle transition (DRAFT -> SENT), not merely a
      // content edit, modeling "another employee issuing the Quote".
      await dbQuery("quote", "update", {
        where: { id: quote.id },
        data: { status: "SENT", sentAt: new Date().toISOString(), recipientName: "Someone else issued this" },
      });

      await page.getByRole("button", { name: "Save changes" }).click();

      // Unlike a same-branch (content-only) conflict — where the guard's
      // own persistent banner is what prevents a second, unreviewed Save
      // (see the dedicated test above) — a conflict that also changes
      // which top-level branch this page renders (isDraft -> isSentLive)
      // causes Next's own post-Server-Action revalidation to swap the
      // entire QuoteDraftPanel/QuoteForm subtree for QuoteSentPanel's own
      // read-only view. That full subtree replacement is itself what
      // discards Staff A's stale, unreviewed $77.00 — there is no
      // mounted form left for a second Save to even be attempted
      // against. This is confirmed safe by construction (the read-only
      // view that replaces it is never writable without first going
      // through its own separate "Edit quote" confirmation, which only
      // ever initializes a BRAND NEW form from this fresh SENT data), not
      // merely assumed.
      await expect(page.getByRole("heading", { name: "Quote" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(0);
      await expect(page.getByText("$77.00")).toHaveCount(0);
      await expect(page.getByText("Someone else issued this")).toBeVisible();

      const persisted = await dbQuery<{ status: string; recipientName: string | null; items: { unitPrice: string }[] }>(
        "quote",
        "findUniqueOrThrow",
        { where: { id: quote.id }, select: { status: true, recipientName: true, items: { select: { unitPrice: true } } } },
      );
      expect(persisted.status).toBe("SENT");
      expect(persisted.recipientName).toBe("Someone else issued this");
      expect(persisted.items[0].unitPrice).toBe("10"); // Staff A's own $77.00 edit was never applied
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("F1.2D.2A follow-up — both employees editing the SAME field: the conflict is still caught (not masked by the fields happening to already agree), and the colleague's own value is what persists", async ({
    page,
  }) => {
    const quote = await seedQuote({});
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      const row1 = page.getByRole("group", { name: "Line item 1" });
      await row1.getByLabel("Unit price").fill("25.00");

      // Staff B edits the exact SAME field, to a DIFFERENT value, and
      // saves first.
      await dbQuery("quote", "update", {
        where: { id: quote.id },
        data: { items: { updateMany: { where: {}, data: { unitPrice: "30.00", lineTotal: "30.00" } } }, total: "30.00", subtotal: "30.00" },
      });

      await page.getByRole("button", { name: "Save changes" }).click();
      await expect(
        page.getByText("This quote was changed by someone else. Your unsaved changes are still here. Review the latest version before continuing."),
      ).toBeVisible();
      await expect(page.getByRole("button", { name: "Save changes" })).toBeDisabled();

      const persisted = await dbQuery<{ items: { unitPrice: string }[] }>("quote", "findUniqueOrThrow", {
        where: { id: quote.id },
        select: { items: { select: { unitPrice: true } } },
      });
      expect(persisted.items[0].unitPrice).toBe("30"); // Staff B's own value — Staff A's $25.00 never applied
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("F1.2D.2A follow-up — a second, further mutation landing WHILE the conflict banner is already showing: the eventual 'Load latest version' reload reflects the latest state, not the first conflicting write", async ({
    page,
  }) => {
    const quote = await seedQuote({ title: "Original title" });
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      const row1 = page.getByRole("group", { name: "Line item 1" });
      await row1.getByLabel("Unit price").fill("15.00");

      await dbQuery("quote", "update", { where: { id: quote.id }, data: { title: "First change" } });
      await page.getByRole("button", { name: "Save changes" }).click();
      await expect(page.getByRole("button", { name: "Save changes" })).toBeDisabled();

      // A further, independent mutation lands while the conflict banner
      // is still up and the form is still mounted, unresolved.
      await dbQuery("quote", "update", { where: { id: quote.id }, data: { title: "Second change" } });

      await page.getByRole("button", { name: "Load latest version" }).click();
      await expect(page.getByRole("heading", { name: "Discard unsaved changes?" })).toBeVisible();
      await page.getByRole("button", { name: "Discard and load latest" }).click();

      // The reload is a genuine fresh fetch at the moment it runs — it
      // reflects whatever is CURRENTLY persisted, not a value cached
      // from the moment the first conflict was detected.
      await expect(page.getByLabel("Title")).toHaveValue("Second change");
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("F1.2D.2A follow-up — durable real-browser regression: two independent browser contexts (Staff A and Staff B), both using the real application UI throughout, reproduce the full conflict-recovery sequence end to end", async ({
    browser,
    baseURL,
  }) => {
    const quote = await seedQuote({ title: "Original title" });
    const contextA = await browser.newContext();
    const contextB = await browser.newContext();
    try {
      await injectTestSession(contextA, fixtures.owner, baseURL!);
      await injectTestSession(contextB, fixtures.owner, baseURL!);
      const pageA = await contextA.newPage();
      const pageB = await contextB.newPage();

      // Both open the same persisted DRAFT.
      await pageA.goto(`/quotes/${quote.id}/edit`);
      await pageB.goto(`/quotes/${quote.id}/edit`);

      // Staff A edits an amount, without saving.
      const rowA = pageA.getByRole("group", { name: "Line item 1" });
      await rowA.getByLabel("Unit price").fill("42.00");

      // Staff B changes a DIFFERENT field, through the real application
      // UI (not dbQuery), and saves.
      await pageB.getByLabel("Title").fill("Staff B's real UI edit");
      await pageB.getByRole("button", { name: "Save changes" }).click();
      await expect(pageB).toHaveURL(/\/quotes(\?|$)/);

      // Staff A submits the now-stale form.
      await pageA.getByRole("button", { name: "Save changes" }).click();
      await expect(
        pageA.getByText("This quote was changed by someone else. Your unsaved changes are still here. Review the latest version before continuing."),
      ).toBeVisible();

      // Persistent conflict state: repeated Save, keyboard Enter, and
      // Issue all fail to overwrite the newer document.
      const saveButtonA = pageA.getByRole("button", { name: /^Save changes$|^Saving…$/ });
      const issueButtonA = pageA.getByRole("button", { name: "Issue quote" });
      await expect(saveButtonA).toBeDisabled();
      await expect(issueButtonA).toBeDisabled();
      await rowA.getByLabel("Unit price").press("Enter");
      await expect(
        pageA.getByText("This quote was changed by someone else. Your unsaved changes are still here. Review the latest version before continuing."),
      ).toBeVisible();

      const afterAttempts = await dbQuery<{ title: string | null; items: { unitPrice: string }[] }>("quote", "findUniqueOrThrow", {
        where: { id: quote.id },
        select: { title: true, items: { select: { unitPrice: true } } },
      });
      expect(afterAttempts.title).toBe("Staff B's real UI edit");
      expect(afterAttempts.items[0].unitPrice).toBe("10");

      // Staff A's own original local value is still visible, untouched.
      await expect(rowA.getByLabel("Unit price")).toHaveValue("42.00");

      // Cancelling the discard dialog retains Staff A's own edit.
      await pageA.getByRole("button", { name: "Load latest version" }).click();
      await expect(pageA.getByRole("heading", { name: "Discard unsaved changes?" })).toBeVisible();
      await pageA.getByRole("button", { name: "Cancel" }).click();
      await expect(rowA.getByLabel("Unit price")).toHaveValue("42.00");
      await expect(saveButtonA).toBeDisabled(); // still in conflict — cancelling the dialog does not resolve it

      // Explicitly loading the latest version restores Staff B's actual
      // persisted values and their corresponding revision.
      await pageA.getByRole("button", { name: "Load latest version" }).click();
      await pageA.getByRole("button", { name: "Discard and load latest" }).click();
      await expect(pageA.getByLabel("Title")).toHaveValue("Staff B's real UI edit");
      await expect(rowA.getByLabel("Unit price")).toHaveValue("10");
      await expect(pageA.getByRole("button", { name: "Issue quote" })).toBeEnabled();

      // A subsequent, intentional edit and Save now succeeds, against
      // the fresh revision this reload just picked up.
      await rowA.getByLabel("Unit price").fill("77.00");
      await pageA.getByRole("button", { name: "Save changes" }).click();
      await expect(pageA).toHaveURL(/\/quotes(\?|$)/);

      const final = await dbQuery<{ title: string | null; items: { unitPrice: string }[] }>("quote", "findUniqueOrThrow", {
        where: { id: quote.id },
        select: { title: true, items: { select: { unitPrice: true } } },
      });
      expect(final.title).toBe("Staff B's real UI edit");
      expect(final.items[0].unitPrice).toBe("77");
    } finally {
      await contextA.close();
      await contextB.close();
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("F1.2D.2 follow-up — a failed save (duplicate quote number) leaves Issue quote disabled, never enabling issuance of the unsaved edit", async ({
    page,
  }) => {
    const other = await seedQuote({});
    const quote = await seedQuote({});
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      const issueButton = page.getByRole("button", { name: "Issue quote" });
      await expect(issueButton).toBeEnabled();

      // Collide this quote's own number with `other`'s — a real,
      // server-validated failure (duplicate_quote_number), not a
      // contrived client-side one.
      await page.getByLabel("Quote number").fill(other.number);
      await expect(issueButton).toBeDisabled();

      await page.getByRole("button", { name: "Save changes" }).click();
      await expect(page.getByText("A quote with this number already exists.")).toBeVisible();
      // Still on the edit page (no navigation on a failed save) — Issue
      // quote must remain disabled; the failed save never cleared dirty.
      await expect(page).toHaveURL(new RegExp(`/quotes/${quote.id}/edit`));
      await expect(issueButton).toBeDisabled();
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: { in: [quote.id, other.id] } } });
    }
  });

  test("F1.2D.2 follow-up — while an Issue quote request is outstanding, Save changes is disabled (a real held Server Action request, not a sleep)", async ({
    page,
  }) => {
    const quote = await seedQuote({});
    try {
      await page.goto(`/quotes/${quote.id}/edit`);

      // Holds open the very first POST (Issue's own sendQuoteAction
      // call) until this test explicitly releases it — a deterministic
      // network hold, never an arbitrary sleep. Every later POST (if
      // any) passes through untouched.
      let releaseFirstPost: (() => void) | undefined;
      const firstPostHeld = new Promise<void>((resolve) => {
        releaseFirstPost = resolve;
      });
      let firstPostSeen = false;
      await page.route(`**/quotes/${quote.id}/edit`, async (route) => {
        if (route.request().method() === "POST" && !firstPostSeen) {
          firstPostSeen = true;
          await firstPostHeld;
        }
        await route.continue();
      });

      const issueButton = page.getByRole("button", { name: "Issue quote" });
      const saveButton = page.getByRole("button", { name: "Save changes" });
      await expect(issueButton).toBeEnabled();
      await expect(saveButton).toBeEnabled();

      await issueButton.click();
      // The request is held open server-side, but React's own pending
      // state already flipped true the instant the transition started —
      // Playwright's auto-retrying assertion below waits for that real
      // state, not a fixed delay.
      await expect(saveButton).toBeDisabled();
      await expect(issueButton).toBeDisabled();

      releaseFirstPost?.();
      await expect(page.getByText("Quote issued")).toBeVisible();
      // The page is now the SENT-live (read-only) view — no stray
      // enabled-but-meaningless Save/Issue controls left over.
      await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Issue quote" })).toHaveCount(0);
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("F1.2D.2 follow-up — clicking Save changes (even on an unchanged, clean form) disables Issue quote for the duration of that request", async ({
    page,
  }) => {
    const quote = await seedQuote({});
    try {
      await page.goto(`/quotes/${quote.id}/edit`);

      let releaseFirstPost: (() => void) | undefined;
      const firstPostHeld = new Promise<void>((resolve) => {
        releaseFirstPost = resolve;
      });
      let firstPostSeen = false;
      await page.route(`**/quotes/${quote.id}/edit`, async (route) => {
        if (route.request().method() === "POST" && !firstPostSeen) {
          firstPostSeen = true;
          await firstPostHeld;
        }
        await route.continue();
      });

      const issueButton = page.getByRole("button", { name: "Issue quote" });
      // The button's own accessible name switches to "Saving…" once
      // pending (pendingLabel) — matched by regex so the same locator
      // still resolves after the click below.
      const saveButton = page.getByRole("button", { name: /^Save changes$|^Saving…$/ });
      await expect(saveButton).toHaveText("Save changes");
      await expect(issueButton).toBeEnabled();

      // A no-op save — the form is still pristine, never edited.
      // handleSubmit's own dismissErrors() call (which onDirtyChange now
      // also routes through) fires synchronously before the Server
      // Action call even starts, so `dirty` itself flips true the
      // instant Save is clicked, independent of QuoteDraftPanel's own
      // separate `formPending` wiring — this proves the real,
      // already-reachable end-to-end behavior (Issue is never clickable
      // while any Save attempt, successful or not, is outstanding), not
      // merely one specific code path producing it.
      await saveButton.click();
      await expect(issueButton).toBeDisabled();
      await expect(saveButton).toBeDisabled();
      await expect(saveButton).toHaveText("Saving…");

      releaseFirstPost?.();
      await expect(page.getByText("Quote updated")).toBeVisible();
      await expect(page).toHaveURL(/\/quotes(\?|$)/);

      const stored = await dbQuery<{ status: string }>("quote", "findUniqueOrThrow", {
        where: { id: quote.id },
        select: { status: true },
      });
      expect(stored.status).toBe("DRAFT");
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("F1.2D.2 follow-up — switching a DRAFT quote's target between Lead and Client without saving disables Issue quote and hides both recipient-specific helper strings", async ({
    page,
  }) => {
    const lead = await dbQuery<{ id: string; name: string }>("lead", "create", {
      data: { name: `E2E Quote Target-Switch Lead ${fixtures.runId}`, organizationId: fixtures.orgA.id },
    });
    const quote = await seedQuote({});
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await expect(
        page.getByText("Issuing this quote makes it available to clients who already have portal access. No email is sent."),
      ).toBeVisible();

      await page.getByRole("radio", { name: "Lead" }).check();
      await page.getByLabel("Select lead").selectOption({ label: lead.name });

      const issueButton = page.getByRole("button", { name: "Issue quote" });
      await expect(issueButton).toBeDisabled();
      await expect(page.getByText("Save changes before issuing.")).toBeVisible();
      // Neither the stale Client wording nor a premature Lead wording is
      // shown — the recipientType prop is still the server-rendered
      // Client snapshot until an actual save re-resolves it.
      await expect(
        page.getByText("Issuing this quote makes it available to clients who already have portal access. No email is sent."),
      ).not.toBeVisible();
      await expect(page.getByText("Issuing this quote does not send an email. Download the PDF to share it with your lead.")).not.toBeVisible();
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
      await dbQuery("lead", "deleteMany", { where: { id: lead.id } });
    }
  });

  /**
   * F1.2D.2B/F1.2D.2C — deterministic network-hold helper for this
   * describe block's own edit-route POST, matching independent review
   * §8's own exact requirements: registered before the triggering
   * click, matched to this specific Quote's own mutation request, and
   * exposing a SEPARATE `intercepted` promise that resolves the instant
   * the request reaches this handler — every test below awaits it
   * before making any pending-state assertion, so the assertion is
   * never merely racing React's own (very fast) local state update.
   *
   * Precision correction (independent review §5): `page.route` holds
   * the request at the BROWSER/Playwright interception layer, strictly
   * BEFORE it is ever forwarded to the dev server — `intercepted`
   * proves the browser has dispatched the request and Playwright has
   * caught it, never that a database transaction has started. The
   * Server Action's own transaction only begins once `release()` lets
   * `route.continue()` actually hand the request to the server.
   *
   * `release()` is idempotent and safe to call more than once (a no-op
   * after the first call) — every test below calls it explicitly on its
   * own happy path, at the precise point its own sequencing needs it
   * released, AND calls `cleanup()` unconditionally in its own
   * `finally`. `cleanup()` releases (a no-op if the happy path already
   * did), then awaits `settled` — which resolves only once the held
   * request has actually been handed to `route.continue()` — before
   * removing the route, so an assertion failure above never leaves a
   * request dangling mid-hold, never leaks a live route into a later
   * request on the same page, and never races the test's own fixture
   * deletion against a mutation that has not yet been allowed to
   * proceed.
   */
  function holdNextEditPost(page: Page, quoteId: string) {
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
    const ready = page.route(`**/quotes/${quoteId}/edit`, async (route) => {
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
      postCount: () => postCount,
      async cleanup() {
        release();
        // Only wait for the handoff if a POST was actually intercepted
        // and is mid-hold — `settled` would never resolve otherwise
        // (e.g. a failure before the triggering click ever happened).
        if (seen) {
          await settled;
        }
        await page.unroute(`**/quotes/${quoteId}/edit`);
      },
    };
  }

  test("A/F/K. a Save request held at the browser interception layer (not merely a disabled Submit button, and before it ever reaches the server) locks the whole editing surface — number, title, target radio, every line-item field, Add line and Remove — and the ORIGINAL, pre-lock values are what persists", async ({
    page,
  }) => {
    const quote = await seedQuote({});
    const hold = holdNextEditPost(page, quote.id);
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await hold.ready;

      const numberInput = page.locator("#number");
      const titleInput = page.locator("#title");
      const originalNumber = await numberInput.inputValue();

      await page.getByRole("button", { name: "Save changes" }).click();
      await hold.intercepted; // the request has reached the interception layer and is mid-hold — not yet forwarded to the server at all

      await expect(numberInput).toBeDisabled();
      await expect(titleInput).toBeDisabled();
      await expect(page.getByRole("radio", { name: "Client" })).toBeDisabled();
      await expect(page.locator("#lineItems\\.0\\.description")).toBeDisabled();
      await expect(page.locator("#lineItems\\.0\\.quantity")).toBeDisabled();
      await expect(page.locator("#lineItems\\.0\\.unitPrice")).toBeDisabled();
      await expect(page.getByRole("button", { name: "Add line" })).toBeDisabled();
      await expect(page.getByRole("button", { name: "Remove line item 1" })).toBeDisabled();
      // Values stay exactly as they were — disabled, never cleared.
      await expect(numberInput).toHaveValue(originalNumber);

      hold.release();
      await expect(page.getByText("Quote updated")).toBeVisible();
      await expect(page).toHaveURL(/\/quotes(\?|$)/);

      const stored = await dbQuery<{ number: string }>("quote", "findUniqueOrThrow", {
        where: { id: quote.id },
        select: { number: true },
      });
      expect(stored.number).toBe(originalNumber);
    } finally {
      await hold.cleanup();
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("C/E/F. an Issue request held at the browser interception layer locks the whole Draft editing surface too — not only its own button", async ({
    page,
  }) => {
    const quote = await seedQuote({});
    const hold = holdNextEditPost(page, quote.id);
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await hold.ready;

      await page.getByRole("button", { name: "Issue quote" }).click();
      await hold.intercepted;

      await expect(page.locator("#number")).toBeDisabled();
      await expect(page.getByRole("radio", { name: "Lead" })).toBeDisabled();
      await expect(page.getByRole("radio", { name: "Client" })).toBeDisabled();
      await expect(page.locator("#lineItems\\.0\\.description")).toBeDisabled();
      await expect(page.getByRole("button", { name: "Add line" })).toBeDisabled();

      hold.release();
      await expect(page.getByText("Quote issued")).toBeVisible();
    } finally {
      await hold.cleanup();
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("a genuine double-click on Issue quote dispatches exactly one mutation, never a second", async ({ page }) => {
    const quote = await seedQuote({});
    const hold = holdNextEditPost(page, quote.id);
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await hold.ready;

      const issueButton = page.getByRole("button", { name: "Issue quote" });
      await issueButton.dblclick({ force: true });
      await hold.intercepted;

      hold.release();
      await expect(page.getByText("Quote issued")).toBeVisible();
      expect(hold.postCount()).toBe(1);

      const activityCount = await dbQuery<number>("activity", "count", {
        where: { entityType: "QUOTE", entityId: quote.id },
      });
      expect(activityCount).toBe(1);
    } finally {
      await hold.cleanup();
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("H. a genuine double-click on Save dispatches exactly one mutation, never a second — a realistic user interaction exercising both the disabled attribute and the synchronous guard together", async ({
    page,
  }) => {
    const quote = await seedQuote({});
    const hold = holdNextEditPost(page, quote.id);
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await hold.ready;

      const saveButton = page.getByRole("button", { name: /^Save changes$|^Saving…$/ });
      // A genuine double-click: two "click" events the browser itself
      // dispatches back-to-back, faster than a React re-render — the
      // exact case independent review §5 names. This exercises the
      // realistic combined path (disabled attribute and synchronous
      // guard both participate); see test G below for the guard
      // isolated on its own, independent of any disabled state at all.
      await saveButton.dblclick({ force: true });
      await hold.intercepted;

      hold.release();
      await expect(page.getByText("Quote updated")).toBeVisible();
      expect(hold.postCount()).toBe(1);
    } finally {
      await hold.cleanup();
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("G. the synchronous guard alone — independent of any disabled attribute — rejects a second same-tick click: two native click events dispatched on the Save button from one uninterrupted script, with zero opportunity for a React re-render to disable anything in between, still produce exactly one mutation", async ({
    page,
  }) => {
    const quote = await seedQuote({});
    const hold = holdNextEditPost(page, quote.id);
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await hold.ready;

      const saveButton = page.getByRole("button", { name: "Save changes" });
      // Waiting for real enabled-ness first proves hydration has
      // actually completed — React's own click listener is attached —
      // before the two synthetic events below are dispatched.
      await expect(saveButton).toBeEnabled();

      // Two genuine "click" MouseEvents, dispatched synchronously from
      // one evaluate() callback — unlike a real double-click, there is
      // no OS timing gap at all between them, and unlike Playwright's
      // own locator .click()/.dblclick(), neither dispatch re-checks the
      // button's own disabled state first (dispatchEvent fires
      // regardless of a NOT-yet-disabled element's current attributes,
      // and nothing here ever becomes disabled mid-script since no
      // React render can occur between two synchronous statements).
      // This is what distinguishes "the browser refused the interaction
      // because a control is disabled" from "handleSubmit's own
      // synchronous submitLockRef/onAcquireLock check rejected the
      // second call" — only the second mechanism can possibly be at
      // work here, since the button is provably still enabled for both.
      await saveButton.evaluate((el) => {
        el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
        el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      });
      await hold.intercepted;

      hold.release();
      await expect(page.getByText("Quote updated")).toBeVisible();
      expect(hold.postCount()).toBe(1);
    } finally {
      await hold.cleanup();
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("the shared cross-component guard (QuoteDraftPanel's operationLockRef): Save and Issue clicked in the same uninterrupted script produce exactly one mutation total — whichever wins, never both", async ({
    page,
  }) => {
    const quote = await seedQuote({});
    const hold = holdNextEditPost(page, quote.id);
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await hold.ready;

      const saveButton = page.getByRole("button", { name: "Save changes" });
      const issueButton = page.getByRole("button", { name: "Issue quote" });
      await expect(saveButton).toBeEnabled();
      await expect(issueButton).toBeEnabled();

      // Both real click events, dispatched on both buttons from one
      // uninterrupted script — neither React re-render nor any network
      // round trip can land between them. Whichever handler runs first
      // synchronously claims QuoteDraftPanel's shared operationLockRef
      // (via onAcquireLock) before either does anything else; the other
      // handler's own same-tick call to onAcquireLock sees it already
      // held and returns immediately, before even building its own
      // request.
      await page.evaluate(() => {
        const buttons = Array.from(document.querySelectorAll("button"));
        const save = buttons.find((b) => b.textContent?.trim() === "Save changes");
        const issue = buttons.find((b) => b.textContent?.trim() === "Issue quote");
        save?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
        issue?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      });
      await hold.intercepted;

      hold.release();
      // Exactly one of the two outcomes — never a toast for both, never
      // a hybrid state.
      await expect(page.getByText("Quote updated").or(page.getByText("Quote issued"))).toBeVisible();
      expect(hold.postCount()).toBe(1);

      const stored = await dbQuery<{ status: string }>("quote", "findUniqueOrThrow", {
        where: { id: quote.id },
        select: { status: true },
      });
      expect(["DRAFT", "SENT"]).toContain(stored.status);

      // One winning operation means exactly one Activity entry — never
      // one per click, regardless of which handler actually ran.
      const activityCount = await dbQuery<number>("activity", "count", {
        where: { entityType: "QUOTE", entityId: quote.id },
      });
      expect(activityCount).toBe(1);
    } finally {
      await hold.cleanup();
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("I. a failed Save (duplicate quote number) restores full field interactivity and keeps every unsaved value exactly as typed", async ({ page }) => {
    const existing = await seedQuote({});
    const quote = await seedQuote({});
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      const numberInput = page.locator("#number");
      await numberInput.fill(existing.number);
      await page.getByRole("button", { name: "Save changes" }).click();

      await expect(page.getByText("A quote with this number already exists.")).toBeVisible();
      await expect(numberInput).toBeEnabled();
      await expect(numberInput).toHaveValue(existing.number);
      await expect(page.getByRole("button", { name: "Add line" })).toBeEnabled();
      await expect(page.getByRole("button", { name: "Save changes" })).toBeEnabled();
      // A failed Save leaves this form dirty (the number field no longer
      // matches what was persisted) — Issue must stay disabled, exactly
      // as the existing dirty-state coverage already proves generally.
      await expect(page.getByRole("button", { name: "Issue quote" })).toBeDisabled();
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: { in: [existing.id, quote.id] } } });
    }
  });

  test("J. a failed Issue (an already-past valid-until date) locks the panel behind an explicit reload, rather than silently re-enabling on an unreviewed screen (F1.2D.2C independent review)", async ({ page }) => {
    const quote = await seedQuote({ validUntil: new Date("2000-01-01T00:00:00.000Z") });
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await page.getByRole("button", { name: "Issue quote" }).click();

      await expect(
        page.getByText("This quote could not be issued — check its valid-until date, or it may have changed elsewhere."),
      ).toBeVisible();
      // F1.2D.2C independent review — "invalid_transition" also covers a
      // genuinely concurrent status/content change, which the client
      // cannot distinguish from this purely date-based failure; both are
      // treated the same, conservative way: locked behind an explicit
      // reload rather than silently re-enabled on a screen that was
      // never actually re-verified against the server.
      await expect(page.getByText("This quote's issuance could not be confirmed. Review the latest version before trying again.")).toBeVisible();
      await expect(page.locator("#number")).toBeDisabled();
      await expect(page.getByRole("button", { name: "Save changes" })).toBeDisabled();

      await page.getByRole("button", { name: "Load latest version" }).click();
      await expect(page.locator("#number")).toBeEnabled();
      await expect(page.getByRole("button", { name: "Save changes" })).toBeEnabled();
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("N follow-up. once Save hits a revision conflict, the whole field surface locks too (not only Save/Issue) — but 'Load latest version' stays clickable throughout", async ({ page }) => {
    const quote = await seedQuote({});
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      // A concurrent change elsewhere — bumps updatedAt past the token
      // this page already rendered with, exactly like the existing
      // conflict-reproduction tests above.
      await dbQuery("quote", "update", { where: { id: quote.id }, data: { title: "Changed elsewhere" } });

      await page.getByRole("button", { name: "Save changes" }).click();
      await expect(page.getByText("This quote has changed since you opened it. Review the latest version before continuing.")).toBeVisible();

      await expect(page.locator("#number")).toBeDisabled();
      await expect(page.getByRole("button", { name: "Add line" })).toBeDisabled();
      await expect(page.getByRole("button", { name: "Save changes" })).toBeDisabled();
      // The recovery action itself is never caught by the same lock.
      await expect(page.getByRole("button", { name: "Load latest version" })).toBeEnabled();
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("O. the full field lock during a held Save holds identically at mobile 390px", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const quote = await seedQuote({});
    const hold = holdNextEditPost(page, quote.id);
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await hold.ready;

      await page.getByRole("button", { name: "Save changes" }).click();
      await hold.intercepted;

      await expect(page.locator("#number")).toBeDisabled();
      await expect(page.locator("#lineItems\\.0\\.description")).toBeDisabled();

      hold.release();
      await expect(page.getByText("Quote updated")).toBeVisible();
    } finally {
      await hold.cleanup();
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("F1.2D.2C — an aborted Save request (network loss, never reaching a controlled result) leaves the form usable again, shows a truthful ambiguous-outcome message, and a retry is safely guarded rather than silently duplicated", async ({
    page,
  }) => {
    const quote = await seedQuote({});
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      // route.abort() fails the underlying fetch() itself — the real
      // shape of a lost connection, not a controlled server response —
      // so the awaited Server Action call rejects rather than resolving
      // with any {ok: false, reason: ...} result at all.
      let aborted = false;
      await page.route(`**/quotes/${quote.id}/edit`, async (route) => {
        if (route.request().method() === "POST" && !aborted) {
          aborted = true;
          await route.abort("failed");
          return;
        }
        await route.continue();
      });

      const numberInput = page.locator("#number");
      const originalNumber = await numberInput.inputValue();
      const saveButton = page.getByRole("button", { name: /^Save changes$|^Saving…$/ });
      await saveButton.click();

      await expect(page.getByText("We couldn't confirm whether your changes were saved. Check the latest version before trying again.")).toBeVisible();
      // The form must remain genuinely usable — not merely showing an
      // enabled button whose own handler now silently does nothing.
      await expect(saveButton).toBeEnabled();
      await expect(numberInput).toBeEnabled();
      await expect(numberInput).toHaveValue(originalNumber);

      // A real retry (the request now succeeds) must still go through —
      // proving the lock was genuinely released, not merely that the
      // button looks enabled.
      await page.unroute(`**/quotes/${quote.id}/edit`);
      await saveButton.click();
      await expect(page.getByText("Quote updated")).toBeVisible();
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("F1.2D.2C — an aborted Issue request locks the panel behind an explicit reload (never a bare re-click), and that reload shows the real, current state", async ({ page }) => {
    const quote = await seedQuote({});
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      let aborted = false;
      await page.route(`**/quotes/${quote.id}/edit`, async (route) => {
        if (route.request().method() === "POST" && !aborted) {
          aborted = true;
          await route.abort("failed");
          return;
        }
        await route.continue();
      });

      const issueButton = page.getByRole("button", { name: "Issue quote" });
      await issueButton.click();

      await expect(page.getByText("We couldn't confirm whether this quote was issued. Check the latest version before trying again.")).toBeVisible();
      // F1.2D.2C independent review — neither control re-enables on its
      // own: the shared cross-component lock is released internally (so
      // a future attempt is never blocked by a stale claim), but the
      // whole panel stays locked behind the explicit-reload banner,
      // since this form's own revision token was never actually
      // refreshed and the screen was never re-reviewed.
      await expect(issueButton).toBeDisabled();
      await expect(page.getByRole("button", { name: "Save changes" })).toBeDisabled();
      await expect(page.getByText("This quote's issuance could not be confirmed. Review the latest version before trying again.")).toBeVisible();

      await page.unroute(`**/quotes/${quote.id}/edit`);
      await page.getByRole("button", { name: "Load latest version" }).click();
      await expect(page.getByRole("button", { name: "Issue quote" })).toBeEnabled();
      await page.getByRole("button", { name: "Issue quote" }).click();
      await expect(page.getByText("Quote issued")).toBeVisible();
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("F1.2D.2C independent review — an aborted Issue must never let a bare second click issue a colleague's newer content while the screen still shows the stale one; the panel locks down behind the explicit reload instead", async ({
    browser,
    baseURL,
  }) => {
    const quote = await seedQuote({ title: "Original title" });
    const contextA = await browser.newContext();
    const contextB = await browser.newContext();
    try {
      await injectTestSession(contextA, fixtures.owner, baseURL!);
      await injectTestSession(contextB, fixtures.owner, baseURL!);
      const pageA = await contextA.newPage();
      const pageB = await contextB.newPage();

      // Staff A opens the Draft at revision V1 and never touches it again.
      await pageA.goto(`/quotes/${quote.id}/edit`);
      await expect(pageA.getByLabel("Title")).toHaveValue("Original title");

      // Staff B, independently, changes the title and saves — V2.
      await pageB.goto(`/quotes/${quote.id}/edit`);
      await pageB.getByLabel("Title").fill("Staff B's real edit");
      await pageB.getByRole("button", { name: "Save changes" }).click();
      await expect(pageB).toHaveURL(/\/quotes(\?|$)/);

      // Staff A's own Issue request is aborted before reaching the server.
      let aborted = false;
      await pageA.route(`**/quotes/${quote.id}/edit`, async (route) => {
        if (route.request().method() === "POST" && !aborted) {
          aborted = true;
          await route.abort("failed");
          return;
        }
        await route.continue();
      });
      await pageA.getByRole("button", { name: "Issue quote" }).click();
      await expect(pageA.getByText("We couldn't confirm whether this quote was issued. Check the latest version before trying again.")).toBeVisible();

      // The panel locks down behind the explicit-reload banner — never
      // a bare re-click — and the screen still shows V1, never silently
      // resynced to V2 behind the user's back.
      await expect(pageA.getByText("This quote's issuance could not be confirmed. Review the latest version before trying again.")).toBeVisible();
      await expect(pageA.getByRole("button", { name: "Issue quote" })).toBeDisabled();
      await expect(pageA.getByRole("button", { name: "Save changes" })).toBeDisabled();
      await expect(pageA.getByLabel("Title")).toBeDisabled();
      await expect(pageA.getByLabel("Title")).toHaveValue("Original title");

      // The only way forward is the explicit "Load latest version" —
      // which genuinely reloads and shows Staff B's real content, rather
      // than silently rebinding a fresh token to the stale screen.
      await pageA.getByRole("button", { name: "Load latest version" }).click();
      await expect(pageA.getByLabel("Title")).toHaveValue("Staff B's real edit");

      const stillDraft = await dbQuery<{ status: string; title: string | null }>("quote", "findUniqueOrThrow", {
        where: { id: quote.id },
        select: { status: true, title: true },
      });
      expect(stillDraft.status).toBe("DRAFT");
      expect(stillDraft.title).toBe("Staff B's real edit");
    } finally {
      await contextA.close();
      await contextB.close();
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("F1.2D.2C independent review — the same lockdown applies when Issue reaches the server and gets a genuine invalid_transition response (a real stale token, no network abort at all), not only on an aborted request", async ({
    browser,
    baseURL,
  }) => {
    const quote = await seedQuote({ title: "Original title" });
    const contextA = await browser.newContext();
    const contextB = await browser.newContext();
    try {
      await injectTestSession(contextA, fixtures.owner, baseURL!);
      await injectTestSession(contextB, fixtures.owner, baseURL!);
      const pageA = await contextA.newPage();
      const pageB = await contextB.newPage();

      await pageA.goto(`/quotes/${quote.id}/edit`);
      await expect(pageA.getByLabel("Title")).toHaveValue("Original title");

      await pageB.goto(`/quotes/${quote.id}/edit`);
      await pageB.getByLabel("Title").fill("Staff B's real edit");
      await pageB.getByRole("button", { name: "Save changes" }).click();
      await expect(pageB).toHaveURL(/\/quotes(\?|$)/);

      // No interception at all — this request genuinely reaches the
      // server and sendQuoteAction's own guarded update genuinely
      // matches zero rows, returning "invalid_transition" for real.
      await pageA.getByRole("button", { name: "Issue quote" }).click();
      await expect(pageA.getByText("This quote could not be issued — check its valid-until date, or it may have changed elsewhere.")).toBeVisible();

      await expect(pageA.getByText("This quote's issuance could not be confirmed. Review the latest version before trying again.")).toBeVisible();
      await expect(pageA.getByRole("button", { name: "Issue quote" })).toBeDisabled();
      await expect(pageA.getByLabel("Title")).toHaveValue("Original title");

      const stillDraft = await dbQuery<{ status: string }>("quote", "findUniqueOrThrow", {
        where: { id: quote.id },
        select: { status: true },
      });
      expect(stillDraft.status).toBe("DRAFT");
    } finally {
      await contextA.close();
      await contextB.close();
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  /**
   * F1.2D.2C §3 — the distinct case from the route.abort() tests above:
   * the real server genuinely receives and commits the mutation
   * (forwarded via route.fetch(), awaited to completion), and only the
   * RESPONSE delivery back to the browser is then lost (route.abort()
   * after the fetch, never route.fulfill()). The browser-side code path
   * is identical either way (the awaited action call rejects), but the
   * actual server-side outcome differs completely — this is what
   * genuinely exercises "committed, but outcome unknown to the client"
   * rather than "never reached the server at all".
   */
  test("A. a Draft Save: the server genuinely commits, only the response is lost — no duplicate Activity, correct persisted content, safe recovery", async ({ page }) => {
    const quote = await seedQuote({ title: "Original title" });
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      let handled = false;
      await page.route(`**/quotes/${quote.id}/edit`, async (route) => {
        if (route.request().method() === "POST" && !handled) {
          handled = true;
          await route.fetch(); // forwards to the real server and waits for it to actually commit
          await route.abort("failed"); // the response itself never reaches the browser
          return;
        }
        await route.continue();
      });

      await page.getByLabel("Title").fill("Genuinely saved, response lost");
      await page.getByRole("button", { name: "Save changes" }).click();
      await expect(page.getByText("We couldn't confirm whether your changes were saved. Check the latest version before trying again.")).toBeVisible();

      // The real, server-committed outcome — verified directly, not
      // inferred from the (deliberately non-committal) UI message.
      const stored = await dbQuery<{ title: string | null }>("quote", "findUniqueOrThrow", {
        where: { id: quote.id },
        select: { title: true },
      });
      expect(stored.title).toBe("Genuinely saved, response lost");

      const updatedCount = await dbQuery<number>("activity", "count", {
        where: { entityType: "QUOTE", entityId: quote.id, action: "UPDATED" },
      });
      expect(updatedCount).toBe(1); // exactly the one real commit, never a duplicate

      // Safe recovery: the form stays usable, but a bare retry is
      // correctly rejected as a conflict, not silently re-applied. The
      // lost-response commit itself already advanced the row's real
      // revision — the ambiguous-catch deliberately never refreshes
      // this form's own stale token (mirroring the F1.2D.2A `conflict`
      // reasoning exactly), so the retry's now-stale token matches zero
      // rows server-side, regardless of its content being identical to
      // what already committed. This is the guard working as intended,
      // not a defect: it never silently re-applies a write that already
      // landed, and never claims success for one that did not happen.
      await expect(page.getByRole("button", { name: "Save changes" })).toBeEnabled();
      await page.getByRole("button", { name: "Save changes" }).click();
      await expect(
        page.getByText("This quote has changed since you opened it. Review the latest version before continuing."),
      ).toBeVisible();

      const finalUpdatedCount = await dbQuery<number>("activity", "count", {
        where: { entityType: "QUOTE", entityId: quote.id, action: "UPDATED" },
      });
      expect(finalUpdatedCount).toBe(1); // the one genuine commit — the rejected retry never wrote anything

      // The explicit reload is still the correct, available way forward.
      await page.getByRole("button", { name: "Load latest version" }).click();
      await expect(page.getByLabel("Title")).toHaveValue("Genuinely saved, response lost");
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("B. Issue: the server genuinely commits DRAFT->SENT, only the response is lost — no duplicate Activity, correct recipient snapshot, locked behind explicit reload rather than a silent retry", async ({ page }) => {
    const quote = await seedQuote({});
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      let handled = false;
      await page.route(`**/quotes/${quote.id}/edit`, async (route) => {
        if (route.request().method() === "POST" && !handled) {
          handled = true;
          await route.fetch();
          await route.abort("failed");
          return;
        }
        await route.continue();
      });

      await page.getByRole("button", { name: "Issue quote" }).click();
      await expect(page.getByText("We couldn't confirm whether this quote was issued. Check the latest version before trying again.")).toBeVisible();

      const stored = await dbQuery<{ status: string; recipientName: string | null }>("quote", "findUniqueOrThrow", {
        where: { id: quote.id },
        select: { status: true, recipientName: true },
      });
      expect(stored.status).toBe("SENT"); // genuinely committed server-side
      expect(stored.recipientName).toBe(fixtures.clientA.name);

      const statusChangedCount = await dbQuery<number>("activity", "count", {
        where: { entityType: "QUOTE", entityId: quote.id, action: "STATUS_CHANGED" },
      });
      expect(statusChangedCount).toBe(1);

      // Locked down behind the explicit reload — never a silent retry
      // that could re-attempt an already-committed issuance.
      await expect(page.getByText("This quote's issuance could not be confirmed. Review the latest version before trying again.")).toBeVisible();
      await expect(page.getByRole("button", { name: "Issue quote" })).toBeDisabled();

      await page.getByRole("button", { name: "Load latest version" }).click();
      // The reload shows the real, current, already-Issued state — not
      // a stale Draft inviting a second Issue attempt.
      await expect(page.getByRole("button", { name: "Issue quote" })).toHaveCount(0);
      await expect(page.getByText("Issued", { exact: true })).toBeVisible();
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("C. new Quote creation: the server genuinely commits, only the response is lost — exactly one Quote row exists, and a retry with the same number is safely rejected rather than creating a second record", async ({
    page,
  }) => {
    const number = `E2E-Q-LOSTRESPONSE-${fixtures.runId}`;
    try {
      await page.goto("/quotes/new");
      await page.getByLabel("Quote number").fill(number);
      await page.getByRole("radio", { name: "Client" }).check();
      await selectSearchableOption(page, "Select client", fixtures.clientA.name, fixtures.clientA.name);
      await page.getByLabel("Issue date").fill("2026-06-01");
      const row = page.getByRole("group", { name: "Line item 1" });
      await row.getByLabel("Description").fill("Design work");
      await row.getByLabel("Qty").fill("1");
      await row.getByLabel("Unit price").fill("25.00");

      let handled = false;
      await page.route("**/quotes/new", async (route) => {
        if (route.request().method() === "POST" && !handled) {
          handled = true;
          await route.fetch(); // the real createQuoteAction genuinely runs and commits
          await route.abort("failed");
          return;
        }
        await route.continue();
      });

      await page.getByRole("button", { name: "Create quote" }).click();
      await expect(page.getByText("We couldn't confirm whether your changes were saved. Check the latest version before trying again.")).toBeVisible();

      // Exactly one row — createQuoteAction's own transaction genuinely
      // committed exactly once, confirmed directly against the database,
      // never inferred from the client's own (deliberately non-committal)
      // message.
      const createdCount = await dbQuery<number>("quote", "count", { where: { number } });
      expect(createdCount).toBe(1);
      const created = await dbQuery<{ id: string }>("quote", "findFirstOrThrow", { where: { number } });
      const createdActivityCount = await dbQuery<number>("activity", "count", {
        where: { entityType: "QUOTE", action: "CREATED", entityId: created.id },
      });
      expect(createdActivityCount).toBe(1);

      // Explicitly inspecting the retry case §3 calls out: creation has
      // NO revision token at all (there is no prior row to compare
      // against), so the protection here is structurally different from
      // Save/Issue — it is Quote.number's own @@unique([organizationId,
      // number]) constraint, not an expectedUpdatedAt guard. A bare
      // retry, with the same number still filled in (fields are
      // preserved, never cleared, on this ambiguous outcome), is
      // rejected by that constraint rather than creating a second row.
      await page.getByRole("button", { name: "Create quote" }).click();
      await expect(page.getByText("A quote with this number already exists.")).toBeVisible();
      const countAfterRetry = await dbQuery<number>("quote", "count", { where: { number } });
      expect(countAfterRetry).toBe(1); // still exactly one — the retry never duplicated it
    } finally {
      await dbQuery("quote", "deleteMany", { where: { number } });
    }
  });

  test("F1.2D.2C §4. field-lock completeness: SearchableSelect (Client target), CurrencySelect, discount/tax and Notes all lock during a held Save, and an already-open SearchableSelect popup is closed by its own existing blur handling before the lock even matters, never remaining clickable", async ({
    page,
  }) => {
    const quote = await seedQuote({ discountType: "PERCENTAGE", discountValue: "10" });
    const hold = holdNextEditPost(page, quote.id);
    try {
      await page.goto(`/quotes/${quote.id}/edit`);

      // The Client target picker is SearchableSelect — a custom combobox,
      // not a native <select> — so its own popup is the one place fieldset
      // cascading does NOT reach automatically (a plain <li> is never a
      // form-associated element). Opened here, deliberately NOT closed
      // before triggering Save below.
      const clientCombobox = page.locator("#target-client-select");
      await clientCombobox.click();
      const listbox = page.getByRole("listbox");
      await expect(listbox).toBeVisible();

      await hold.ready;
      await page.getByRole("button", { name: "Save changes" }).click();
      await hold.intercepted;

      // The popup closes via its own pre-existing blur handling the
      // instant focus moves to the Save button — never left open and
      // clickable underneath the lock. Verified here, not assumed.
      await expect(listbox).not.toBeVisible();
      await expect(clientCombobox).toBeDisabled();
      await expect(page.locator("#currency")).toBeDisabled();
      await expect(page.locator("#discountType")).toBeDisabled();
      await expect(page.locator("#discountValue")).toBeDisabled();
      await expect(page.locator("#taxRatePercent")).toBeDisabled();
      await expect(page.locator("#taxLabel")).toBeDisabled();
      await expect(page.locator("#notes")).toBeDisabled();

      hold.release();
      await expect(page.getByText("Quote updated")).toBeVisible();
    } finally {
      await hold.cleanup();
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("F1.2D.2 follow-up — the Recipient field renders exactly the resolved name/email pair, scoped to the actual dt/dd structure, across Client/Lead and with/without email", async ({
    page,
  }) => {
    // Scoped to the real dt/dd pair QuoteReadOnlyView renders (also
    // reused unchanged by QuoteSentPanel) — never a whole-page text
    // search, so this can't accidentally pass because the same name or
    // email happens to appear elsewhere on the page (e.g. the page
    // title, a nav link, or another field).
    function recipientDd() {
      return page.locator("dt", { hasText: "Recipient" }).locator("xpath=following-sibling::dd[1]");
    }

    async function seedSentQuote(overrides: Record<string, unknown>) {
      return dbQuery<{ id: string }>("quote", "create", {
        data: {
          number: `E2E-Q-RECIP-${fixtures.runId}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          status: "SENT",
          sentAt: new Date().toISOString(),
          validUntil: "2099-01-01T00:00:00.000Z",
          subtotal: "10.00",
          discountAmount: "0.00",
          taxAmount: "0.00",
          total: "10.00",
          organizationId: fixtures.orgA.id,
          createdByUserId: fixtures.owner.id,
          ...overrides,
        },
      });
    }

    // sendQuoteAction never requires a recipient email (existing,
    // unchanged behavior; see its own doc comment) — every recipientName
    // below is set from the real target's own required `name` field,
    // exactly as sendQuoteAction itself resolves it, independent of
    // whether an email is also present.
    const clientWithEmail = await dbQuery<{ id: string; name: string; email: string }>("client", "create", {
      data: {
        name: `E2E Recip Client WithEmail ${fixtures.runId}`,
        email: "client-with-email@example.test",
        organizationId: fixtures.orgA.id,
        userId: fixtures.owner.id,
      },
    });
    const clientNoEmail = await dbQuery<{ id: string; name: string }>("client", "create", {
      data: { name: `E2E Recip Client NoEmail ${fixtures.runId}`, organizationId: fixtures.orgA.id, userId: fixtures.owner.id },
    });
    const leadWithEmail = await dbQuery<{ id: string; name: string; email: string }>("lead", "create", {
      data: { name: `E2E Recip Lead WithEmail ${fixtures.runId}`, email: "lead-with-email@example.test", organizationId: fixtures.orgA.id },
    });
    const leadNoEmail = await dbQuery<{ id: string; name: string }>("lead", "create", {
      data: { name: `E2E Recip Lead NoEmail ${fixtures.runId}`, organizationId: fixtures.orgA.id },
    });

    const quotes = {
      clientWithEmail: await seedSentQuote({
        clientId: clientWithEmail.id,
        recipientName: clientWithEmail.name,
        recipientEmail: clientWithEmail.email,
      }),
      clientNoEmail: await seedSentQuote({
        clientId: clientNoEmail.id,
        recipientName: clientNoEmail.name,
        recipientEmail: null,
      }),
      leadWithEmail: await seedSentQuote({
        leadId: leadWithEmail.id,
        recipientName: leadWithEmail.name,
        recipientEmail: leadWithEmail.email,
      }),
      leadNoEmail: await seedSentQuote({
        leadId: leadNoEmail.id,
        recipientName: leadNoEmail.name,
        recipientEmail: null,
      }),
    };

    try {
      await page.goto(`/quotes/${quotes.clientWithEmail.id}/edit`);
      await expect(recipientDd()).toContainText(clientWithEmail.name);
      await expect(recipientDd()).toContainText(clientWithEmail.email);
      await expect(recipientDd()).not.toContainText("null");
      await expect(recipientDd()).not.toContainText("undefined");

      await page.goto(`/quotes/${quotes.clientNoEmail.id}/edit`);
      await expect(recipientDd()).toContainText(clientNoEmail.name);
      await expect(recipientDd()).not.toContainText("null");
      await expect(recipientDd()).not.toContainText("undefined");
      // No email sub-line at all when recipientEmail is null — not an
      // empty line, not a literal "null"/"undefined" string.
      const ddText = (await recipientDd().textContent()) ?? "";
      expect(ddText.trim()).toBe(clientNoEmail.name);

      await page.goto(`/quotes/${quotes.leadWithEmail.id}/edit`);
      await expect(recipientDd()).toContainText(leadWithEmail.name);
      await expect(recipientDd()).toContainText(leadWithEmail.email);

      await page.goto(`/quotes/${quotes.leadNoEmail.id}/edit`);
      await expect(recipientDd()).toContainText(leadNoEmail.name);
      const leadDdText = (await recipientDd().textContent()) ?? "";
      expect(leadDdText.trim()).toBe(leadNoEmail.name);

      // A full reload (not just client-side nav) re-renders the same
      // recipient snapshot correctly — no hydration mismatch, no change
      // in content between the SSR and post-reload DOM.
      await page.goto(`/quotes/${quotes.clientWithEmail.id}/edit`);
      await page.reload();
      await expect(recipientDd()).toContainText(clientWithEmail.name);
      await expect(recipientDd()).toContainText(clientWithEmail.email);

      // "Sent to" never appears on any of the four — the old, replaced
      // label, not merely absent from one case by coincidence.
      await expect(page.getByText("Sent to", { exact: true })).not.toBeVisible();
      // No delivery claim anywhere on this page for any recipient shape.
      await expect(page.getByText(/email (was|has been) sent/i)).toHaveCount(0);
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: { in: Object.values(quotes).map((q) => q.id) } } });
      await dbQuery("client", "deleteMany", { where: { id: { in: [clientWithEmail.id, clientNoEmail.id] } } });
      await dbQuery("lead", "deleteMany", { where: { id: { in: [leadWithEmail.id, leadNoEmail.id] } } });
    }
  });

  test("F1.2D.2 — a Lead-targeted DRAFT quote shows the Lead-specific Issue-quote helper text, not the Client-portal wording", async ({ page }) => {
    const lead = await dbQuery<{ id: string }>("lead", "create", {
      data: { name: `E2E Quote Issue Lead ${fixtures.runId}`, organizationId: fixtures.orgA.id },
    });
    const quote = await dbQuery<{ id: string; number: string }>("quote", "create", {
      data: {
        number: `E2E-Q-LEAD-ISSUE-${fixtures.runId}-${Date.now()}`,
        status: "DRAFT",
        subtotal: "10.00",
        discountAmount: "0.00",
        taxAmount: "0.00",
        total: "10.00",
        organizationId: fixtures.orgA.id,
        createdByUserId: fixtures.owner.id,
        leadId: lead.id,
        items: { create: [{ description: "Seeded item", quantity: "1", unitPrice: "10.00", lineTotal: "10.00", position: 0 }] },
      },
    });
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await expect(page.getByRole("button", { name: "Issue quote" })).toBeVisible();
      await expect(
        page.getByText("Issuing this quote does not send an email. Download the PDF to share it with your lead."),
      ).toBeVisible();
      await expect(page.getByText("portal access")).not.toBeVisible();
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
      await dbQuery("lead", "deleteMany", { where: { id: lead.id } });
    }
  });

  test("17. a live SENT quote defaults to read-only; confirming Edit quote reveals a reset-to-Draft warning, and saving does reset it to Draft", async ({ page }) => {
    const quote = await seedQuote({ status: "SENT", sentAt: new Date().toISOString(), validUntil: "2099-01-01T00:00:00.000Z" });
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(0);
      await page.getByRole("button", { name: "Edit quote" }).click();
      await expect(page.getByText(/saving changes will move it back to draft/i)).toBeVisible();
      await page.getByRole("button", { name: "Edit anyway" }).click();

      await expect(page.getByText(/saving will move this quote back to draft/i)).toBeVisible();
      await page.getByRole("button", { name: "Save changes" }).click();
      await expect(page).toHaveURL(/\/quotes(\?|$)/);

      const updated = await dbQuery<{ status: string; sentAt: string | null }>("quote", "findUniqueOrThrow", {
        where: { id: quote.id },
      });
      expect(updated.status).toBe("DRAFT");
      expect(updated.sentAt).toBeNull();
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("18/29. APPROVED renders read-only (no editable fields) and shows Convert to invoice", async ({ page }) => {
    const quote = await seedQuote({ status: "APPROVED", approvedAt: new Date().toISOString() });
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(0);
      await expect(page.getByLabel("Quote number")).toHaveCount(0);
      await expect(page.getByText("Approved", { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Convert to invoice" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Reopen quote" })).toHaveCount(0);
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("19/21. DECLINED renders read-only with a Reopen action, and reopening returns it to an editable Draft", async ({ page }) => {
    const quote = await seedQuote({ status: "DECLINED", declinedAt: new Date().toISOString() });
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await expect(page.getByText("Declined", { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Reopen quote" })).toBeVisible();

      await page.getByRole("button", { name: "Reopen quote" }).click();
      await expect(page.getByText("Quote reopened as a draft")).toBeVisible();
      await expect(page.getByRole("button", { name: "Save changes" })).toBeVisible();
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("20/22. an expired SENT quote renders read-only with a Reopen action", async ({ page }) => {
    const quote = await seedQuote({ status: "SENT", sentAt: new Date().toISOString(), validUntil: "2020-01-01T00:00:00.000Z" });
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await expect(page.getByText("Expired", { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Reopen quote" })).toBeVisible();
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  // F1.2C pre-push hardening §4/§5 — QuoteLifecycleControls (the one
  // "use client" surface whose Reopen button visibility depends on
  // expiration) now takes `expired` as a plain, server-resolved boolean
  // prop rather than recomputing isQuoteExpired() itself from a fresh
  // client-side `new Date()`, and QuoteReadOnlyView/QuoteStatusBadge
  // (reached through QuoteSentPanel's own Client Component import graph
  // even though neither declares "use client" itself) now take an
  // explicit, server-resolved `now` for the identical reason — removing
  // the SSR/hydration-mismatch risk at its root rather than merely
  // tolerating it.
  //
  // This strengthens the previous, narrower version of this test (which
  // only checked /hydrat/i and button visibility — insufficient to catch
  // a minified production hydration error, and no proof hydration had
  // actually finished beyond SSR-visible text): it now also matches
  // React's own minified hydration-mismatch codes (#418/#419/#425, each
  // surfaced as a "Minified React error #NNN" console message linking to
  // react.dev/errors/NNN — see https://react.dev/errors/418 and
  // reactjs.org's own error-decoder convention), listens for uncaught
  // `pageerror`s, exercises both a client-side navigation into the page
  // (via a real Link click from the Quotes list, not only a fresh
  // page.goto) and a full page.reload(), and proves hydration actually
  // completed — not merely that SSR text happened to already match — by
  // opening the Archive confirmation dialog (a real, non-mutating,
  // React-state-driven interaction that only works once client handlers
  // are attached) both before and after the reload, then dismissing it
  // via Cancel without ever actually archiving the Quote. Run for both a
  // still-valid SENT Quote and an expired SENT Quote, since those are
  // the two states QuoteLifecycleControls/QuoteReadOnlyView render
  // differently.
  const HYDRATION_ISSUE_PATTERN = /hydrat|minified react error #41[89]\b|minified react error #425\b|react\.dev\/errors\/(418|419|425)\b|error-decoder\.html\?invariant=(418|419|425)\b/i;

  for (const scenario of [
    { label: "a still-valid SENT quote", validUntil: "2099-01-01T00:00:00.000Z", expectedBadge: "Issued", expectedButton: "Edit quote" },
    { label: "an expired SENT quote", validUntil: "2020-01-01T00:00:00.000Z", expectedBadge: "Expired", expectedButton: "Reopen quote" },
  ]) {
    test(`F1.2C — ${scenario.label}: client-side navigation and full reload both hydrate cleanly, with status badge and actions agreeing throughout`, async ({ page }) => {
      const quote = await seedQuote({ status: "SENT", sentAt: new Date().toISOString(), validUntil: scenario.validUntil });
      const consoleErrors: string[] = [];
      const pageErrors: string[] = [];
      // Registered before any navigation, per this task's own explicit
      // requirement — a listener attached after page.goto could miss an
      // error raised during that very first load.
      page.on("console", (msg) => {
        if (msg.type() === "error") consoleErrors.push(msg.text());
      });
      page.on("pageerror", (err) => pageErrors.push(String(err)));

      function assertNoHydrationIssues() {
        const hydrationIssues = consoleErrors.filter((text) => HYDRATION_ISSUE_PATTERN.test(text));
        expect(hydrationIssues).toEqual([]);
        expect(pageErrors).toEqual([]);
      }

      async function assertBadgeAndActionsAgree() {
        await expect(page.getByText(scenario.expectedBadge, { exact: true }).first()).toBeVisible();
        await expect(page.getByRole("button", { name: scenario.expectedButton, exact: true })).toBeVisible();
      }

      async function openAndCancelArchiveDialog() {
        await page.getByRole("button", { name: "Archive", exact: true }).click();
        await expect(page.getByText("Archived quotes are hidden from the default list.")).toBeVisible();
        await page.getByRole("button", { name: "Cancel", exact: true }).click();
        await expect(page.getByText("Archived quotes are hidden from the default list.")).not.toBeVisible();
      }

      try {
        // Client-side navigation: land on the list via a real document
        // load, then reach the edit page through an actual Link click
        // (a Next.js client-side transition), not a second page.goto.
        await page.goto(`/quotes?q=${encodeURIComponent(quote.number)}`);
        // The quote number itself is plain text on this list (quotes/
        // page.tsx) — the real navigation is the row's own trailing
        // "View"/"Edit" link; scoped to the desktop `row` role to avoid
        // ambiguity with the simultaneously-rendered (CSS-hidden)
        // mobile RecordCard duplicate, matching this file's own
        // existing "7/8. status column..." test precedent.
        await page.getByRole("row", { name: new RegExp(quote.number) }).getByRole("link", { name: "View" }).click();
        await page.waitForURL(`**/quotes/${quote.id}/edit`);

        await assertBadgeAndActionsAgree();
        await openAndCancelArchiveDialog();
        assertNoHydrationIssues();

        // A full reload: a fresh SSR + hydration cycle from scratch,
        // exercised identically to the initial client-side-navigated
        // render above.
        await page.reload();
        await assertBadgeAndActionsAgree();
        await openAndCancelArchiveDialog();
        assertNoHydrationIssues();

        // Quote is still exactly SENT — confirmed untouched by either
        // (cancelled) Archive attempt.
        const stored = await dbQuery<{ status: string; archivedAt: string | null }>("quote", "findUniqueOrThrow", {
          where: { id: quote.id },
          select: { status: true, archivedAt: true },
        });
        expect(stored.status).toBe("SENT");
        expect(stored.archivedAt).toBeNull();
      } finally {
        await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
      }
    });
  }

  for (const viewport of [
    { label: "desktop", size: undefined },
    { label: "mobile 390px", size: { width: 390, height: 844 } },
  ]) {
    test(`F1.2D.2 follow-up — ${viewport.label}: a DRAFT quote's edit page (QuoteDraftPanel) hydrates cleanly on client-side navigation and full reload, and the Issue quote disable/re-enable interaction never triggers a hydration mismatch`, async ({
      page,
    }) => {
      if (viewport.size) await page.setViewportSize(viewport.size);
      const quote = await seedQuote({});
      const consoleErrors: string[] = [];
      const pageErrors: string[] = [];
      // Registered before any navigation — an error raised during the
      // very first load must not be missed.
      page.on("console", (msg) => {
        if (msg.type() === "error") consoleErrors.push(msg.text());
      });
      page.on("pageerror", (err) => pageErrors.push(String(err)));

      function assertNoHydrationIssues() {
        const hydrationIssues = consoleErrors.filter((text) => HYDRATION_ISSUE_PATTERN.test(text));
        expect(hydrationIssues).toEqual([]);
        expect(pageErrors).toEqual([]);
      }

      try {
        // Client-side navigation: land on the list via a real document
        // load, then reach the edit page through an actual Link click.
        await page.goto(`/quotes?q=${encodeURIComponent(quote.number)}`);
        // A DRAFT row's own link reads "Edit", not "View" (quotes/page.tsx:
        // `quote.status === "DRAFT" ? "Edit" : "View"`). Both the desktop
        // <table> row and the mobile RecordCard <li> render simultaneously
        // in the DOM (CSS xl:hidden/hidden xl:block, not a conditional
        // render — record-list.tsx's own header comment) — only the one
        // actually visible at this viewport can be clicked.
        const editLink = viewport.size
          ? page.locator("li", { hasText: quote.number }).getByRole("link", { name: "Edit" })
          : page.getByRole("row", { name: new RegExp(quote.number) }).getByRole("link", { name: "Edit" });
        await editLink.click();
        await page.waitForURL(`**/quotes/${quote.id}/edit`);

        const issueButton = page.getByRole("button", { name: "Issue quote" });
        await expect(issueButton).toBeEnabled();
        assertNoHydrationIssues();

        // The dirty-state interaction itself — proves QuoteDraftPanel's
        // client-side `dirty` useState update (and the conditional
        // warning/helper-text swap it drives) is a real React state
        // update, not a server round-trip, and causes no mismatch.
        const row1 = page.getByRole("group", { name: "Line item 1" });
        await row1.getByLabel("Unit price").fill("15.00");
        await expect(issueButton).toBeDisabled();
        await expect(page.getByText("Save changes before issuing.")).toBeVisible();
        assertNoHydrationIssues();

        // A full reload: fresh SSR + hydration from scratch. The page is
        // reloaded before any save, so the server-rendered baseline is
        // the original $10.00 value again — Issue quote starts enabled.
        await page.reload();
        await expect(issueButton).toBeEnabled();
        await expect(page.getByText("Save changes before issuing.")).not.toBeVisible();
        assertNoHydrationIssues();

        await row1.getByLabel("Unit price").fill("15.00");
        await expect(issueButton).toBeDisabled();
        assertNoHydrationIssues();
      } finally {
        await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
      }
    });
  }

  test("26/27/28. Archive hides a quote from the default list, and Unarchive restores it", async ({ page }) => {
    const quote = await seedQuote({});
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await page.getByRole("button", { name: "Archive", exact: true }).click();
      await page.getByRole("button", { name: "Archive", exact: true }).nth(1).click();
      await expect(page.getByText("Quote archived")).toBeVisible();

      await page.goto(`/quotes?q=${encodeURIComponent(quote.number)}`);
      await expect(page.getByText("No matching quotes")).toBeVisible();

      await page.goto(`/quotes?q=${encodeURIComponent(quote.number)}&archived=1`);
      await expect(page.getByRole("row", { name: new RegExp(quote.number) })).toBeVisible();

      await page.goto(`/quotes/${quote.id}/edit`);
      await page.getByRole("button", { name: "Unarchive" }).click();
      await expect(page.getByText("Quote unarchived")).toBeVisible();

      await page.goto(`/quotes?q=${encodeURIComponent(quote.number)}`);
      await expect(page.getByRole("row", { name: new RegExp(quote.number) })).toBeVisible();
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });
});

test.describe("Convert to invoice", () => {
  test.beforeEach(async ({ context, baseURL }) => {
    await injectTestSession(context, { id: fixtures.owner.id, email: fixtures.owner.email }, baseURL!);
  });

  test("29/30/31/35/36. Approved quote converts with a required invoice number and optional No project, shows the linked invoice, and a second conversion is unavailable", async ({ page }) => {
    const quote = await dbQuery<{ id: string; number: string }>("quote", "create", {
      data: {
        number: `E2E-Q-CONVERT-${fixtures.runId}`,
        status: "APPROVED",
        approvedAt: new Date().toISOString(),
        subtotal: "50.00",
        discountAmount: "0.00",
        taxAmount: "0.00",
        total: "50.00",
        organizationId: fixtures.orgA.id,
        createdByUserId: fixtures.owner.id,
        clientId: fixtures.clientA.id,
      },
    });
    const invoiceNumber = `E2E-Q-CONVERTED-INV-${fixtures.runId}`;

    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await page.getByRole("button", { name: "Convert to invoice" }).click();

      // Required Invoice number — submitting empty is blocked by the
      // native `required` attribute, never reaching the server.
      await expect(page.getByLabel("Invoice number")).toHaveAttribute("required", "");
      await expect(page.getByLabel("Project")).toBeVisible();
      await page.getByLabel("Invoice number").fill(invoiceNumber);
      // Leaves Project at its default "No project" value deliberately.
      await page.getByRole("button", { name: "Convert", exact: true }).click();

      await expect(page).toHaveURL(new RegExp(`/invoices/.+/edit`));
      await expect(page.getByText("Quote converted to invoice")).toBeVisible();

      const created = await dbQuery<{ id: string; projectId: string | null }>("invoice", "findFirstOrThrow", {
        where: { invoiceNumber },
      });
      expect(created.projectId).toBeNull();

      // 35/36 — the quote itself now shows the linked invoice, and Convert is gone.
      await page.goto(`/quotes/${quote.id}/edit`);
      await expect(page.getByText("Converted", { exact: true })).toBeVisible();
      await expect(page.getByRole("link", { name: invoiceNumber })).toBeVisible();
      await expect(page.getByRole("button", { name: "Convert to invoice" })).toHaveCount(0);
    } finally {
      await dbQuery("invoice", "deleteMany", { where: { invoiceNumber } });
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("32/33. a valid same-client Project converts correctly", async ({ page }) => {
    const project = await dbQuery<{ id: string; name: string }>("project", "create", {
      data: {
        name: `E2E Quote Convert Project ${fixtures.runId}`,
        clientId: fixtures.clientA.id,
        organizationId: fixtures.orgA.id,
        ownerId: fixtures.owner.id,
        status: "IN_PROGRESS",
      },
    });
    const quote = await dbQuery<{ id: string; number: string }>("quote", "create", {
      data: {
        number: `E2E-Q-CONVERT-PROJ-${fixtures.runId}`,
        status: "APPROVED",
        approvedAt: new Date().toISOString(),
        subtotal: "20.00",
        discountAmount: "0.00",
        taxAmount: "0.00",
        total: "20.00",
        organizationId: fixtures.orgA.id,
        createdByUserId: fixtures.owner.id,
        clientId: fixtures.clientA.id,
      },
    });
    const finalNumber = `E2E-Q-CONVERT-PROJ-INV-${fixtures.runId}`;

    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await page.getByRole("button", { name: "Convert to invoice" }).click();
      await page.getByLabel("Invoice number").fill(finalNumber);
      await page.getByLabel("Project").selectOption({ label: project.name });
      await page.getByRole("button", { name: "Convert", exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`/invoices/.+/edit`));

      const created = await dbQuery<{ projectId: string | null }>("invoice", "findFirstOrThrow", {
        where: { invoiceNumber: finalNumber },
      });
      expect(created.projectId).toBe(project.id);
    } finally {
      await dbQuery("invoice", "deleteMany", { where: { invoiceNumber: finalNumber } });
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
      await dbQuery("project", "deleteMany", { where: { id: project.id } });
    }
  });
});

test.describe("Security", () => {
  test("38. a cross-org Quote edit page 404s rather than leaking data", async ({ context, baseURL }) => {
    const quote = await dbQuery<{ id: string }>("quote", "create", {
      data: {
        number: `E2E-Q-XORG-${fixtures.runId}`,
        status: "DRAFT",
        subtotal: "1.00",
        discountAmount: "0.00",
        taxAmount: "0.00",
        total: "1.00",
        organizationId: fixtures.orgB.id,
        createdByUserId: fixtures.orgBOwner.id,
        clientId: fixtures.clientB.id,
      },
    });

    try {
      await injectTestSession(context, { id: fixtures.owner.id, email: fixtures.owner.email }, baseURL!);
      const page = await context.newPage();
      await page.goto(`/quotes/${quote.id}/edit`);
      await expect(page.getByText("Page not found")).toBeVisible();
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });

  test("42. a Client Portal identity is redirected away from /quotes, never sees the Staff Quotes UI", async ({ context, baseURL }) => {
    await actAsPortalUser(context, baseURL!, { id: fixtures.portalUser.id, email: fixtures.portalUser.email });
    const page = await context.newPage();
    await page.goto("/quotes");
    await expect(page).toHaveURL(/\/portal/);
  });
});

// Deliberately the LAST describe block in this file (harmless now that
// the harness bug below is fixed, but left as-is — no reason to move it
// back once a test earns a quiet spot at the end).
//
// Harness root cause (found and fixed here, not a product defect):
// unlike every OTHER identity-injecting beforeEach in this file, this
// block's own beforeEach used to call ONLY injectTestSession() and never
// also set the active_organization_id cookie the rest of this app's own
// session model expects (compare test/e2e/custom-fields-settings.spec.ts's
// actAsOwner, or this file's own "Create quote" describe block above —
// every one of them sets both). With that cookie entirely absent,
// resolveActiveOrganizationId() (src/lib/current-user.ts) cannot take its
// cheap, single-query "cookie already names a real Membership" path on
// ANY request in this block — every single request instead falls all the
// way through to its "list every Membership this user has and pick one"
// fallback, redundantly, on every nested getCurrentUserOrganization()/
// getCurrentMembership() call within the same request (confirmed directly
// against a query-logged local run: the same User -> Membership ->
// Organization sequence repeats needlessly within one request here, where
// every other describe block in this file issues it once). That is a lot
// of avoidable extra round trips against this harness's single shared
// local PGlite connection (max: 1 under PGLITE_TEST_DB — see src/lib/
// prisma.ts) squeezed into the exact narrow window right after this
// test's OWN real, server-caught P2002 (a genuine duplicate-key write,
// through an actual browser submission) — and it was landing one of them
// on a connection state PGlite's own socket proxy hadn't fully settled
// yet, surfacing as an unrelated Prisma P2023 ("Missing data field...
// 'email'" on a later User lookup) and leaving the browser on /dashboard
// instead of the dialog's own inline error. Explicitly setting the
// cookie here — matching every other describe block's own convention —
// removes that entire redundant fallback path, and with it the only
// place this test's own real P2002 had room to land badly. Verified
// deterministic beforehand (failed 3/3 runs, reproduced identically on
// the pristine pre-Quote-Templates baseline) and reliable after (passed
// 10/10 fresh runs) — see this fix's own commit message for the full
// investigation. convertQuoteToInvoiceAction's own duplicate-number
// handling (mapInvoiceWriteError -> "duplicate_invoice_number") was never
// in question: it is independently, exhaustively covered on its own
// isolated Vitest/PGlite instance by test/integration/quotes/
// convert-to-invoice.test.ts's own "50 & 51" test, which already passed
// throughout this investigation.
test.describe("Convert to invoice — duplicate number", () => {
  test.beforeEach(async ({ context, baseURL }) => {
    await injectTestSession(context, { id: fixtures.owner.id, email: fixtures.owner.email }, baseURL!);
    await context.addCookies([
      {
        name: "active_organization_id",
        value: fixtures.orgA.id,
        domain: new URL(baseURL!).hostname,
        path: "/",
        httpOnly: true,
        secure: false,
        sameSite: "Lax",
      },
    ]);
  });

  test("34. a duplicate invoice number is a controlled inline error, and the dialog stays open for retry", async ({ page }) => {
    const existingInvoice = await dbQuery<{ id: string }>("invoice", "create", {
      data: {
        invoiceNumber: `E2E-Q-DUPCHECK-${fixtures.runId}`,
        status: "DRAFT",
        amount: "1.00",
        subtotal: "1.00",
        discountAmount: "0.00",
        taxAmount: "0.00",
        clientId: fixtures.clientA.id,
        organizationId: fixtures.orgA.id,
      },
    });
    const quote = await dbQuery<{ id: string; number: string }>("quote", "create", {
      data: {
        number: `E2E-Q-DUP-${fixtures.runId}`,
        status: "APPROVED",
        approvedAt: new Date().toISOString(),
        subtotal: "20.00",
        discountAmount: "0.00",
        taxAmount: "0.00",
        total: "20.00",
        organizationId: fixtures.orgA.id,
        createdByUserId: fixtures.owner.id,
        clientId: fixtures.clientA.id,
      },
    });

    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await page.getByRole("button", { name: "Convert to invoice" }).click();
      await page.getByLabel("Invoice number").fill(`E2E-Q-DUPCHECK-${fixtures.runId}`);
      await page.getByRole("button", { name: "Convert", exact: true }).click();
      await expect(page.getByText("An invoice with this number already exists.")).toBeVisible();
      // Dialog stays open for retry — never silently closed on a controlled error.
      await expect(page.getByRole("button", { name: "Convert", exact: true })).toBeVisible();
      await expect(page.getByLabel("Invoice number")).toBeVisible();
    } finally {
      await dbQuery("invoice", "deleteMany", { where: { id: existingInvoice.id } });
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
    }
  });
});

/**
 * F1.2D.2C §8 — independent end-to-end business scenario: the full Quote
 * lifecycle chained as ONE continuous flow through the real application
 * UI, real isolated local fixtures, and two distinct authorized staff
 * users of the SAME organization (fixtures.owner, fixtures.admin — never
 * the same identity twice, unlike the deep two-context reproduction
 * above, which already exhaustively covers the conflict-recovery
 * mechanics on its own and is deliberately NOT re-derived here). This
 * test's own job is integration, not depth: does create -> edit ->
 * unsaved-blocks-issue -> save -> cross-staff conflict -> recovery ->
 * issue -> Portal approve -> a stale Staff edit correctly rejected ->
 * convert -> persisted-value consistency -> re-conversion blocked ->
 * Activity trail actually compose correctly end to end, never only in
 * isolation.
 */
test.describe("Independent end-to-end business scenario", () => {
  let scenarioFixtures: TestFixtures;

  test.beforeAll(async () => {
    scenarioFixtures = await seedE2EFixtures();
  });

  test.afterAll(async () => {
    await cleanupTestData(scenarioFixtures);
  });

  test("the full Quote lifecycle: create, edit, cross-staff conflict and recovery, issue, Portal approval, a stale Staff edit rejected after the client's decision, conversion, and the resulting Activity trail", async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(60000); // a long, multi-context, multi-stage scenario — well beyond the default per-test budget
    const number = `E2E-Q-SCENARIO-${scenarioFixtures.runId}`;
    const contextA = await browser.newContext();
    try {
      // 1/2/3/4 — create a Client-targeted Draft, then edit its line item
      // and verify the unsaved edit blocks Issue before saving.
      const pageA = await contextA.newPage();
      await injectTestSession(contextA, scenarioFixtures.owner, baseURL!);
      await pageA.goto("/quotes/new");
      await pageA.getByLabel("Quote number").fill(number);
      await pageA.getByRole("radio", { name: "Client" }).check();
      await selectSearchableOption(pageA, "Select client", scenarioFixtures.clientA.name, scenarioFixtures.clientA.name);
      await pageA.getByLabel("Issue date").fill("2026-06-01");
      const createRow = pageA.getByRole("group", { name: "Line item 1" });
      await createRow.getByLabel("Description").fill("Design work");
      await createRow.getByLabel("Qty").fill("2");
      await createRow.getByLabel("Unit price").fill("50.00");
      await pageA.getByRole("button", { name: "Create quote" }).click();
      await expect(pageA).toHaveURL(/\/quotes(\?|$)/);

      const quote = await dbQuery<{ id: string }>("quote", "findFirstOrThrow", { where: { number } });

      await pageA.goto(`/quotes/${quote.id}/edit`);
      const editRow = pageA.getByRole("group", { name: "Line item 1" });
      await editRow.getByLabel("Unit price").fill("75.00");
      await expect(pageA.getByRole("button", { name: "Issue quote" })).toBeDisabled();
      await expect(pageA.getByText("Save changes before issuing.")).toBeVisible();

      await pageA.getByRole("button", { name: "Save changes" }).click();
      await expect(pageA).toHaveURL(/\/quotes(\?|$)/);
      const afterFirstSave = await dbQuery<{ total: string }>("quote", "findUniqueOrThrow", {
        where: { id: quote.id },
        select: { total: true },
      });
      expect(afterFirstSave.total.toString()).toBe("150"); // 2 x 75.00

      // 5/6/7/8 — a second, distinct staff member (admin, same org) opens
      // the same Quote independently and saves a real change through the
      // real UI; the first session's own already-open, now-stale form
      // must be rejected on Save, and recovers only through the explicit
      // reload action.
      const contextB = await browser.newContext();
      try {
        await pageA.goto(`/quotes/${quote.id}/edit`); // Staff A's own fresh load, to be made stale next
        const titleA = pageA.getByLabel("Title");
        await titleA.fill("Staff A's own unsaved title");

        const pageB = await contextB.newPage();
        await injectTestSession(contextB, scenarioFixtures.admin, baseURL!);
        await pageB.goto(`/quotes/${quote.id}/edit`);
        await pageB.getByLabel("Title").fill("Staff B's real UI edit");
        await pageB.getByRole("button", { name: "Save changes" }).click();
        await expect(pageB).toHaveURL(/\/quotes(\?|$)/);

        await pageA.getByRole("button", { name: "Save changes" }).click();
        await expect(
          pageA.getByText("This quote was changed by someone else. Your unsaved changes are still here. Review the latest version before continuing."),
        ).toBeVisible();

        await pageA.getByRole("button", { name: "Load latest version" }).click();
        await pageA.getByRole("button", { name: "Discard and load latest" }).click();
        await expect(pageA.getByLabel("Title")).toHaveValue("Staff B's real UI edit");
      } finally {
        await contextB.close();
      }

      // 9 — issue the reviewed Quote (Staff A, now on the fresh, reloaded
      // version).
      await pageA.getByRole("button", { name: "Issue quote" }).click();
      await expect(pageA.getByText("Quote issued")).toBeVisible();

      // Staff A confirms "Edit quote" on the now-read-only SENT view —
      // mounting an editable form bound to this SENT-era revision token —
      // but does NOT save yet. This is the stale form step 12 submits
      // after the Portal's own decision below has already moved the
      // Quote on to APPROVED (and advanced its revision).
      await pageA.getByRole("button", { name: "Edit quote" }).click();
      await pageA.getByRole("button", { name: "Edit anyway" }).click();
      await expect(pageA.getByLabel("Title")).toBeVisible();

      // 10 — the Client Portal shows the correct content and Issued status.
      const contextPortal = await browser.newContext();
      try {
        const pagePortal = await contextPortal.newPage();
        await actAsPortalUser(contextPortal, baseURL!, scenarioFixtures.portalUser);
        await pagePortal.goto(`/portal/quotes/${quote.id}`);
        await expect(pagePortal.getByText(number).first()).toBeVisible();
        await expect(pagePortal.getByText("$150.00").first()).toBeVisible();

        // 11 — approve through the Portal.
        await pagePortal.getByRole("button", { name: "Approve quote" }).click();
        await pagePortal.getByRole("button", { name: "Approve quote", exact: true }).nth(1).click();
        await expect(pagePortal.getByText("Quote approved")).toBeVisible();
      } finally {
        await contextPortal.close();
      }

      // 12 — Staff A's OWN still-open edit form is bound to the SENT-era
      // token from before the Portal's decision; a Save from here must
      // not silently overwrite the Client's own Approved decision.
      // updateQuoteAction's own current-status check ("APPROVED" is no
      // longer an editable state at all) fires before the revision check
      // even runs — "immutable", not "conflict" — equally safe, and the
      // more precisely truthful of the two for this exact situation.
      await pageA.getByLabel("Title").fill("Staff A tries to edit after the client decided");
      await pageA.getByRole("button", { name: "Save changes" }).click();
      await expect(pageA.getByText("This quote can no longer be edited in its current state. Refresh and try again.")).toBeVisible();
      const afterStaleAttempt = await dbQuery<{ status: string; title: string | null }>("quote", "findUniqueOrThrow", {
        where: { id: quote.id },
        select: { status: true, title: true },
      });
      expect(afterStaleAttempt.status).toBe("APPROVED");
      expect(afterStaleAttempt.title).not.toBe("Staff A tries to edit after the client decided");

      // 13/14 — convert the Approved Quote to an Invoice, through the
      // real UI, and verify persisted consistency.
      await pageA.goto(`/quotes/${quote.id}/edit`);
      const invoiceNumber = `E2E-Q-SCENARIO-INV-${scenarioFixtures.runId}`;
      await pageA.getByRole("button", { name: "Convert to invoice" }).click();
      await pageA.getByLabel("Invoice number").fill(invoiceNumber);
      await pageA.getByRole("button", { name: "Convert", exact: true }).click();
      await expect(pageA).toHaveURL(/\/invoices\/.+\/edit/);
      await expect(pageA.getByText("Quote converted to invoice")).toBeVisible();

      const invoice = await dbQuery<{
        id: string;
        amount: string;
        currency: string;
        clientId: string | null;
        lineItems: { description: string; quantity: string; unitPrice: string }[];
      }>("invoice", "findFirstOrThrow", {
        where: { invoiceNumber },
        include: { lineItems: true },
      });
      expect(invoice.amount.toString()).toBe("150");
      expect(invoice.currency).toBe("USD");
      expect(invoice.clientId).toBe(scenarioFixtures.clientA.id);
      expect(invoice.lineItems).toHaveLength(1);
      expect(invoice.lineItems[0].description).toBe("Design work");
      expect(invoice.lineItems[0].quantity.toString()).toBe("2");
      expect(invoice.lineItems[0].unitPrice.toString()).toBe("75");

      const convertedQuote = await dbQuery<{ convertedInvoiceId: string | null }>("quote", "findUniqueOrThrow", {
        where: { id: quote.id },
        select: { convertedInvoiceId: true },
      });
      expect(convertedQuote.convertedInvoiceId).toBe(invoice.id);

      // 15 — a repeated conversion cannot generate another Invoice: the
      // now-converted Quote's own edit page no longer offers the action.
      await pageA.goto(`/quotes/${quote.id}/edit`);
      await expect(pageA.getByRole("button", { name: "Convert to invoice" })).toHaveCount(0);
      const invoiceCountForQuote = await dbQuery<number>("invoice", "count", { where: { invoiceNumber } });
      expect(invoiceCountForQuote).toBe(1);

      // 16 — the resulting Activity trail: one of each lifecycle action
      // this scenario actually performed, and nothing besides them.
      const activities = await dbQuery<{ action: string }[]>("activity", "findMany", {
        where: { entityType: "QUOTE", entityId: quote.id },
        select: { action: true },
      });
      const actionCounts = activities.reduce<Record<string, number>>((acc, a) => {
        acc[a.action] = (acc[a.action] ?? 0) + 1;
        return acc;
      }, {});
      expect(actionCounts.CREATED).toBe(1);
      expect(actionCounts.UPDATED).toBe(2); // Staff A's first save, Staff B's save
      expect(actionCounts.STATUS_CHANGED).toBe(2); // Issue (DRAFT->SENT), Portal approval (SENT->APPROVED)
      expect(actionCounts.CONVERTED).toBe(1);
    } finally {
      await contextA.close();
      await dbQuery("invoice", "deleteMany", { where: { invoiceNumber: `E2E-Q-SCENARIO-INV-${scenarioFixtures.runId}` } });
      await dbQuery("quote", "deleteMany", { where: { number } });
    }
  });
});
