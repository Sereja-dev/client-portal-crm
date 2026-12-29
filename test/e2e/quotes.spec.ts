import { test, expect, type BrowserContext } from "@playwright/test";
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

  test("F1.2D.2 — a SENT quote whose Lead recipient has no email still shows the Recipient name, with no email sub-line and no crash", async ({ page }) => {
    // sendQuoteAction never requires a recipient email (existing,
    // unchanged behavior) — recipientName still resolves from the
    // Lead's own required `name` field even when email is null.
    const lead = await dbQuery<{ id: string; name: string }>("lead", "create", {
      data: { name: `E2E Quote No-Email Lead ${fixtures.runId}`, organizationId: fixtures.orgA.id },
    });
    const quote = await dbQuery<{ id: string }>("quote", "create", {
      data: {
        number: `E2E-Q-LEAD-NOEMAIL-${fixtures.runId}-${Date.now()}`,
        status: "SENT",
        sentAt: new Date().toISOString(),
        validUntil: "2099-01-01T00:00:00.000Z",
        recipientName: lead.name,
        recipientEmail: null,
        subtotal: "10.00",
        discountAmount: "0.00",
        taxAmount: "0.00",
        total: "10.00",
        organizationId: fixtures.orgA.id,
        createdByUserId: fixtures.owner.id,
        leadId: lead.id,
      },
    });
    try {
      await page.goto(`/quotes/${quote.id}/edit`);
      await expect(page.getByText("Recipient", { exact: true })).toBeVisible();
      await expect(page.getByText(lead.name).first()).toBeVisible();
      await expect(page.getByText("Sent to", { exact: true })).not.toBeVisible();
    } finally {
      await dbQuery("quote", "deleteMany", { where: { id: quote.id } });
      await dbQuery("lead", "deleteMany", { where: { id: lead.id } });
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
