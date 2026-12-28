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
    ...overrides,
  };
}

function renderTab(invoices: ProjectInvoiceRow[]): string {
  return renderToStaticMarkup(<ProjectInvoicesTab clientId="client-1" invoices={invoices} />);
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
