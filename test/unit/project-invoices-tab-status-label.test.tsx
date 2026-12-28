import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Prisma } from "@/generated/prisma/client";
import type { ProjectInvoiceRow } from "@/app/(dashboard)/projects/[id]/profile-query";

// project-invoices-tab.tsx imports PROJECT_TAB_ROW_BOUND from its sibling
// profile-query.ts, which pulls in `server-only` (via Prisma) — an
// existing, unrelated coupling this slice did not introduce. Mocked here
// only so this component can be rendered in isolation outside its real
// Server Component tree, same as any other test that stubs an unrelated
// module boundary; the real constant's value (20) is preserved so no
// test behavior depends on this being a stub.
vi.mock("@/app/(dashboard)/projects/[id]/profile-query", () => ({ PROJECT_TAB_ROW_BOUND: 20 }));

const { ProjectInvoicesTab } = await import("@/app/(dashboard)/projects/[id]/project-invoices-tab");

/**
 * Financial Consistency Slice F1 — real-render coverage for the Project
 * Hub's own Invoices tab, the first of the two confirmed presentation
 * inconsistencies the audit identified: this component used to pass
 * `status` to `StatusBadge` with no `label`, so a SENT invoice rendered
 * the generic formatter's "Sent" instead of the canonical "Issued" every
 * other invoice surface already uses.
 */
function invoiceRow(overrides: Partial<ProjectInvoiceRow> = {}): ProjectInvoiceRow {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    invoiceNumber: "INV-0001",
    status: "SENT",
    amount: new Prisma.Decimal("500.00"),
    currency: "USD",
    issueDate: new Date("2026-01-01T00:00:00.000Z"),
    dueDate: null,
    // Deliberately distinct from issueDate (F1.1) — a fixture where both
    // fields happened to be equal could pass even if the component
    // picked the wrong one.
    createdAt: new Date("2025-12-20T00:00:00.000Z"),
    ...overrides,
  };
}

function renderTab(invoices: ProjectInvoiceRow[]): string {
  return renderToStaticMarkup(<ProjectInvoicesTab clientId="client-1" invoices={invoices} />);
}

// Mirrors the component's own unchanged, unpinned formatDateOnlyForDisplay(date)
// call for issueDate/dueDate (locale intentionally left as the runtime's own
// ambient default — out of F1.1's scope) — never hardcode an en-US-style
// literal here, since this test suite's own CI/dev environments have
// genuinely different ambient locales (confirmed this session: ru-RU here).
function docDate(date: Date): string {
  return date.toLocaleDateString(undefined, { timeZone: "UTC" });
}

// Mirrors InvoiceCreatedDate's own pre-hydration branch exactly: its locale
// is hardcoded "en-US" by design (see its own doc comment), unlike
// docDate() above.
function createdDate(date: Date): string {
  return date.toLocaleDateString("en-US", { timeZone: "UTC" });
}

describe("ProjectInvoicesTab — invoice status label (Financial Consistency Slice F1)", () => {
  it("a SENT invoice renders the canonical 'Issued' label, never the internal 'Sent' word, anywhere in the tab", () => {
    const html = renderTab([invoiceRow({ status: "SENT" })]);
    expect(html).toContain("Issued");
    expect(html).not.toContain("Sent");
  });

  it("an invoice issued without sending (status SENT, no email-attempt data passed to this component at all) is never presented as emailed merely because its internal lifecycle status is SENT", () => {
    // This component only ever receives `status`/`amount`/dates — it has
    // no InvoiceEmailAttempt data to render in the first place, so it
    // structurally cannot claim a send/delivery event happened. The
    // "Issued" label itself (unlike the old "Sent" label) makes no such
    // claim either.
    const html = renderTab([invoiceRow({ status: "SENT" })]);
    expect(html).toContain("Issued");
    expect(html).not.toMatch(/emailed|delivered|sent to|sent via/i);
  });

  it("Draft, Paid, Overdue, and Cancelled labels continue to render exactly as before — only SENT's own label changed", () => {
    const cases: { status: ProjectInvoiceRow["status"]; label: string }[] = [
      { status: "DRAFT", label: "Draft" },
      { status: "PAID", label: "Paid" },
      { status: "OVERDUE", label: "Overdue" },
      { status: "CANCELLED", label: "Cancelled" },
    ];
    for (const { status, label } of cases) {
      const html = renderTab([invoiceRow({ status })]);
      expect(html).toContain(label);
    }
  });

  it("the invoice's real data (number, amount, currency) renders unaffected by the label correction", () => {
    const html = renderTab([invoiceRow({ status: "SENT", invoiceNumber: "INV-0042", currency: "EUR", amount: new Prisma.Decimal("1234.56") })]);
    expect(html).toContain("INV-0042");
    expect(html).toContain("1,234.56");
  });
});

/**
 * Financial Consistency Slice F1.1 — a DRAFT invoice has not been
 * issued yet, so its secondary text must show when the draft record
 * was actually created ("Created", invoice.createdAt), never the
 * still-editable document issueDate under an "Issued"/"Issue date"
 * label (the confirmed defect: a DRAFT row read "Issued {issueDate}",
 * implying a completed event that never happened). Every status's own
 * createdAt/issueDate are deliberately given different values below —
 * a test using equal values could pass even if the component rendered
 * the wrong field.
 */
describe("ProjectInvoicesTab — draft creation date vs. document issue date (F1.1)", () => {
  it("DRAFT: renders 'Created' with the actual createdAt, never the issueDate, when the two differ", () => {
    const createdAt = new Date("2025-11-01T00:00:00.000Z");
    const issueDate = new Date("2026-03-15T00:00:00.000Z");
    const html = renderTab([invoiceRow({ status: "DRAFT", createdAt, issueDate })]);
    expect(html).toContain("Created:");
    expect(html).toContain(createdDate(createdAt));
    expect(html).not.toContain(docDate(issueDate));
    expect(html).not.toContain("Issue date");
  });

  it("DRAFT with a future issueDate still displays the real (past) creation date, never the future document date", () => {
    const createdAt = new Date("2026-01-10T00:00:00.000Z");
    const futureIssueDate = new Date("2027-06-01T00:00:00.000Z");
    const html = renderTab([invoiceRow({ status: "DRAFT", createdAt, issueDate: futureIssueDate })]);
    expect(html).toContain("Created:");
    expect(html).toContain(createdDate(createdAt));
    expect(html).not.toContain(docDate(futureIssueDate));
  });

  it("DRAFT with a past issueDate different from createdAt still displays the real creation date", () => {
    const createdAt = new Date("2026-02-01T00:00:00.000Z");
    const pastIssueDate = new Date("2020-01-06T00:00:00.000Z");
    const html = renderTab([invoiceRow({ status: "DRAFT", createdAt, issueDate: pastIssueDate })]);
    expect(html).toContain("Created:");
    expect(html).toContain(createdDate(createdAt));
    expect(html).not.toContain(docDate(pastIssueDate));
  });

  it("a recurring-generated DRAFT (scheduled occurrence issueDate, distinct from its own creation instant) still displays its real creation date, not the scheduled occurrence date", () => {
    // Recurring generation (lib/recurring-invoices/generate.ts) sets
    // issueDate to the scheduled occurrence date, independent of when
    // generation actually ran. This component receives the same shape
    // regardless of origin, so this is the same createdAt-vs-issueDate
    // mismatch as the manual-draft cases above, with realistic values.
    const generatedAt = new Date("2026-04-05T00:00:00.000Z");
    const occurrenceDate = new Date("2026-04-01T00:00:00.000Z");
    const html = renderTab([invoiceRow({ status: "DRAFT", createdAt: generatedAt, issueDate: occurrenceDate })]);
    expect(html).toContain("Created:");
    expect(html).toContain(createdDate(generatedAt));
    expect(html).not.toContain(docDate(occurrenceDate));
  });

  it("SENT: renders 'Issue date' with the actual issueDate, never createdAt, and the status badge remains 'Issued'", () => {
    const createdAt = new Date("2026-06-01T00:00:00.000Z");
    const issueDate = new Date("2026-08-21T00:00:00.000Z");
    const html = renderTab([invoiceRow({ status: "SENT", createdAt, issueDate })]);
    expect(html).toContain("Issue date:");
    expect(html).toContain(docDate(issueDate));
    expect(html).not.toContain(createdDate(createdAt));
    expect(html).toContain("Issued");
    expect(html).not.toContain("Created:");
  });

  it("OVERDUE, PAID and CANCELLED all render 'Issue date' with the actual issueDate and their own correct status badge, never 'Created'", () => {
    const createdAt = new Date("2026-01-01T00:00:00.000Z");
    const issueDate = new Date("2026-02-14T00:00:00.000Z");
    const cases: { status: ProjectInvoiceRow["status"]; badgeLabel: string }[] = [
      { status: "OVERDUE", badgeLabel: "Overdue" },
      { status: "PAID", badgeLabel: "Paid" },
      { status: "CANCELLED", badgeLabel: "Cancelled" },
    ];
    for (const { status, badgeLabel } of cases) {
      const html = renderTab([invoiceRow({ status, createdAt, issueDate })]);
      expect(html).toContain("Issue date:");
      expect(html).toContain(docDate(issueDate));
      expect(html).not.toContain("Created:");
      expect(html).toContain(badgeLabel);
    }
  });

  it("preserves the existing due-date suffix exactly, for both a DRAFT 'Created' row and an issued 'Issue date' row", () => {
    const dueDate = new Date("2026-09-21T00:00:00.000Z");
    const draftHtml = renderTab([
      invoiceRow({ status: "DRAFT", createdAt: new Date("2026-08-01T00:00:00.000Z"), dueDate }),
    ]);
    expect(draftHtml).toContain(`· Due ${docDate(dueDate)}`);
    const sentHtml = renderTab([
      invoiceRow({ status: "SENT", issueDate: new Date("2026-08-21T00:00:00.000Z"), dueDate }),
    ]);
    expect(sentHtml).toContain(`· Due ${docDate(dueDate)}`);
  });

  it("never fabricates a due-date suffix when dueDate is null, for either a DRAFT or an issued invoice", () => {
    const draftHtml = renderTab([invoiceRow({ status: "DRAFT", dueDate: null })]);
    expect(draftHtml).not.toContain("Due");
    const sentHtml = renderTab([invoiceRow({ status: "SENT", dueDate: null })]);
    expect(sentHtml).not.toContain("Due");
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
