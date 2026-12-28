import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Prisma } from "@/generated/prisma/client";
import { ClientInvoicesTab } from "@/app/(dashboard)/clients/[id]/invoices-tab";
import type { ClientInvoiceRow } from "@/app/(dashboard)/clients/[id]/profile-query";

/**
 * Financial Consistency Slice F1.1 — the Client Hub's own Invoices tab
 * had the identical semantic inconsistency as the Project Hub's (a
 * DRAFT row's desktop column and mobile field were both unconditionally
 * labeled "Issued", bound to the still-editable document issueDate).
 * This file is this component's first-ever direct-render test (none
 * previously existed, confirmed by the completed F1.1 audit).
 *
 * `ClientInvoicesTab` has no runtime coupling to its own sibling
 * profile-query.ts at all — `ClientInvoiceRow` is imported with `import
 * type`, erased at compile time — so, unlike the Project Hub's own test,
 * no module mock is needed here.
 */
function invoiceRow(overrides: Partial<ClientInvoiceRow> = {}): ClientInvoiceRow {
  return {
    id: "22222222-2222-2222-2222-222222222222",
    invoiceNumber: "INV-1000",
    status: "SENT",
    amount: new Prisma.Decimal("250.00"),
    currency: "USD",
    issueDate: new Date("2026-01-01T00:00:00.000Z"),
    dueDate: null,
    // Deliberately distinct from issueDate — a fixture where both fields
    // happened to be equal could pass even if the component picked the
    // wrong one.
    createdAt: new Date("2025-12-01T00:00:00.000Z"),
    ...overrides,
  };
}

function renderTab(invoices: ClientInvoiceRow[]): string {
  return renderToStaticMarkup(<ClientInvoicesTab clientId="client-1" invoices={invoices} />);
}

// Mirrors this component's own unchanged, unpinned formatDate(date) call
// for issueDate/dueDate (locale intentionally left as the runtime's own
// ambient default — out of F1.1's scope).
function docDate(date: Date): string {
  return date.toLocaleDateString();
}

// Mirrors InvoiceCreatedDate's own pre-hydration branch exactly: its
// locale is hardcoded "en-US" by design.
function createdDate(date: Date): string {
  return date.toLocaleDateString("en-US", { timeZone: "UTC" });
}

describe("ClientInvoicesTab — document date column header", () => {
  it("the desktop table's own column header reads the neutral 'Date', never the unconditional 'Issued'", () => {
    const html = renderTab([invoiceRow({ status: "DRAFT" })]);
    expect(html).toContain(">Date<");
    expect(html).not.toContain(">Issued<");
  });
});

describe("ClientInvoicesTab — draft creation date vs. document issue date (F1.1)", () => {
  it("DRAFT: both the desktop cell and the mobile field pair the label 'Created' with the actual createdAt, never the issueDate", () => {
    const createdAt = new Date("2025-10-01T00:00:00.000Z");
    const issueDate = new Date("2026-04-20T00:00:00.000Z");
    const html = renderTab([invoiceRow({ status: "DRAFT", createdAt, issueDate })]);
    // Desktop: the label and value are two separate text nodes in the
    // same cell (compact two-line presentation) — both must be present.
    expect(html).toContain("Created");
    expect(html).toContain(createdDate(createdAt));
    expect(html).not.toContain(docDate(issueDate));
    expect(html).not.toContain("Issue date");
    // Exactly one "Created" label (desktop cell + mobile field, each
    // paired with exactly one date value — not duplicated inside the
    // value itself).
    expect(html.match(/Created/g)?.length).toBe(2);
  });

  it("DRAFT with a future issueDate still displays the real (past) creation date, never the future document date", () => {
    const createdAt = new Date("2026-01-15T00:00:00.000Z");
    const futureIssueDate = new Date("2027-09-01T00:00:00.000Z");
    const html = renderTab([invoiceRow({ status: "DRAFT", createdAt, issueDate: futureIssueDate })]);
    expect(html).toContain(createdDate(createdAt));
    expect(html).not.toContain(docDate(futureIssueDate));
  });

  it("DRAFT with a past issueDate different from createdAt still displays the real creation date", () => {
    const createdAt = new Date("2026-03-01T00:00:00.000Z");
    const pastIssueDate = new Date("2020-01-06T00:00:00.000Z");
    const html = renderTab([invoiceRow({ status: "DRAFT", createdAt, issueDate: pastIssueDate })]);
    expect(html).toContain(createdDate(createdAt));
    expect(html).not.toContain(docDate(pastIssueDate));
  });

  it("a recurring-generated DRAFT (scheduled occurrence issueDate, distinct from its own creation instant) still displays its real creation date", () => {
    const generatedAt = new Date("2026-05-05T00:00:00.000Z");
    const occurrenceDate = new Date("2026-05-01T00:00:00.000Z");
    const html = renderTab([invoiceRow({ status: "DRAFT", createdAt: generatedAt, issueDate: occurrenceDate })]);
    expect(html).toContain(createdDate(generatedAt));
    expect(html).not.toContain(docDate(occurrenceDate));
  });

  it("SENT: both the desktop cell and the mobile field pair the label 'Issue date' with the actual issueDate, never createdAt, and the status badge remains 'Issued'", () => {
    const createdAt = new Date("2026-06-10T00:00:00.000Z");
    const issueDate = new Date("2026-08-21T00:00:00.000Z");
    const html = renderTab([invoiceRow({ status: "SENT", createdAt, issueDate })]);
    expect(html).toContain("Issue date");
    expect(html).toContain(docDate(issueDate));
    expect(html).not.toContain(createdDate(createdAt));
    expect(html).toContain("Issued");
    expect(html).not.toContain(">Created<");
    expect(html.match(/Issue date/g)?.length).toBe(2);
  });

  it("OVERDUE, PAID and CANCELLED all pair 'Issue date' with the actual issueDate and their own correct status badge, never 'Created'", () => {
    const createdAt = new Date("2026-01-01T00:00:00.000Z");
    const issueDate = new Date("2026-02-14T00:00:00.000Z");
    const cases: { status: ClientInvoiceRow["status"]; badgeLabel: string }[] = [
      { status: "OVERDUE", badgeLabel: "Overdue" },
      { status: "PAID", badgeLabel: "Paid" },
      { status: "CANCELLED", badgeLabel: "Cancelled" },
    ];
    for (const { status, badgeLabel } of cases) {
      const html = renderTab([invoiceRow({ status, createdAt, issueDate })]);
      expect(html).toContain("Issue date");
      expect(html).toContain(docDate(issueDate));
      expect(html).not.toContain(createdDate(createdAt));
      expect(html).toContain(badgeLabel);
    }
  });

  it("preserves the existing Due column/field exactly, for both a DRAFT 'Created' row and an issued 'Issue date' row", () => {
    const dueDate = new Date("2026-09-21T00:00:00.000Z");
    const draftHtml = renderTab([
      invoiceRow({ status: "DRAFT", createdAt: new Date("2026-08-01T00:00:00.000Z"), dueDate }),
    ]);
    expect(draftHtml).toContain(docDate(dueDate));
    const sentHtml = renderTab([
      invoiceRow({ status: "SENT", issueDate: new Date("2026-08-21T00:00:00.000Z"), dueDate }),
    ]);
    expect(sentHtml).toContain(docDate(dueDate));
  });

  it("renders the placeholder dash, never a fabricated date, when dueDate is null — for both a DRAFT and an issued invoice", () => {
    const draftHtml = renderTab([invoiceRow({ status: "DRAFT", dueDate: null })]);
    expect(draftHtml).toContain("—");
    const sentHtml = renderTab([invoiceRow({ status: "SENT", dueDate: null })]);
    expect(sentHtml).toContain("—");
  });

  it("a mixed-status list renders each row's own correct date type and value independently", () => {
    const draftCreatedAt = new Date("2026-01-01T00:00:00.000Z");
    const draftIssueDate = new Date("2026-05-01T00:00:00.000Z");
    const sentCreatedAt = new Date("2026-02-02T00:00:00.000Z");
    const sentIssueDate = new Date("2026-06-02T00:00:00.000Z");
    const paidCreatedAt = new Date("2026-03-03T00:00:00.000Z");
    const paidIssueDate = new Date("2026-07-03T00:00:00.000Z");
    const html = renderTab([
      invoiceRow({ id: "a", status: "DRAFT", invoiceNumber: "INV-D1", createdAt: draftCreatedAt, issueDate: draftIssueDate }),
      invoiceRow({ id: "b", status: "SENT", invoiceNumber: "INV-S1", createdAt: sentCreatedAt, issueDate: sentIssueDate }),
      invoiceRow({ id: "c", status: "PAID", invoiceNumber: "INV-P1", createdAt: paidCreatedAt, issueDate: paidIssueDate }),
    ]);
    expect(html).toContain(createdDate(draftCreatedAt)); // DRAFT's own createdAt
    expect(html).not.toContain(docDate(draftIssueDate)); // DRAFT's own issueDate, never shown
    expect(html).toContain(docDate(sentIssueDate)); // SENT's own issueDate
    expect(html).not.toContain(createdDate(sentCreatedAt)); // SENT's own createdAt, never shown
    expect(html).toContain(docDate(paidIssueDate)); // PAID's own issueDate
    expect(html).not.toContain(createdDate(paidCreatedAt)); // PAID's own createdAt, never shown
  });

  it("before hydration (server render), a DRAFT's createdAt renders as a deterministic UTC calendar date — the same value a first client paint must match to avoid a React hydration mismatch", () => {
    // renderToStaticMarkup exercises exactly the pre-hydration code path
    // (useSyncExternalStore's getServerSnapshot) — this is NOT a claim
    // that post-hydration, viewer-local behavior was verified here; that
    // is covered separately by the Playwright hydration suite.
    const createdAt = new Date("2026-01-06T23:30:00.000Z"); // near UTC midnight
    const html = renderTab([invoiceRow({ status: "DRAFT", createdAt })]);
    expect(html).toContain(createdDate(createdAt));
  });
});
