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

// F1.1 follow-up — a passthrough spy on the real formatter (never a
// fake implementation: `mockImplementation(actual.formatDateOnlyForDisplay)`
// delegates to it, so every other assertion in this file still sees its
// true return value). Lets one test assert the component actually
// calls this canonical, UTC-safe formatter for issueDate/dueDate — the
// only way to detect a future regression that bypasses it (e.g.
// reverts to a bare, unpinned `date.toLocaleDateString()`) in every
// environment, including a CI runner whose own ambient timezone
// already happens to be UTC, where a literal-string comparison alone
// would not notice the dropped UTC pin (see
// date-only-timezone-isolation.test.ts's own header comment for the
// full rationale).
const { formatDateOnlyForDisplaySpy } = vi.hoisted(() => ({ formatDateOnlyForDisplaySpy: vi.fn() }));
vi.mock("@/lib/invoices/date-only", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/invoices/date-only")>();
  formatDateOnlyForDisplaySpy.mockImplementation(actual.formatDateOnlyForDisplay);
  return { ...actual, formatDateOnlyForDisplay: formatDateOnlyForDisplaySpy };
});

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

// F1.1 follow-up — the component now pins "en-US" explicitly on every
// date it renders (issueDate/dueDate via formatDateOnlyForDisplay, and
// createdAt's own pre-hydration branch via InvoiceCreatedDate), so
// Created/Issue date/Due never mix digit order within one list
// regardless of this process's own ambient locale. Both helpers below
// share the identical formula for that reason; kept as two names for
// call-site clarity (one names the document-date formatter, the other
// InvoiceCreatedDate's own pre-hydration branch).
function enUsUtcDate(date: Date): string {
  return date.toLocaleDateString("en-US", { timeZone: "UTC" });
}
function docDate(date: Date): string {
  return enUsUtcDate(date);
}
function createdDate(date: Date): string {
  return enUsUtcDate(date);
}

/**
 * Splits static-markup HTML into each top-level <tagName>'s own outer
 * HTML fragment, by locating every real opening-tag boundary (followed
 * by a space or '>', so "<li" never matches inside e.g. "<liX") and
 * slicing up to the next one. Safe here specifically because none of
 * this component's rows nest another element of the same tag name
 * inside themselves (confirmed by reading the component) — a generic
 * HTML parser would be overkill, and this test suite adds no new
 * dependency to get one.
 */
function topLevelFragments(html: string, tagName: string): string[] {
  const marker = `<${tagName}`;
  const closeTag = `</${tagName}>`;
  const fragments: string[] = [];
  let idx = html.indexOf(marker);
  while (idx !== -1) {
    const nextChar = html[idx + marker.length];
    if (nextChar === " " || nextChar === ">") {
      // Bounded by THIS element's own matching close tag, never by the
      // next element's start or end-of-string — the last element in a
      // list has no "next start" to stop at, and naively slicing to
      // end-of-string would swallow any unrelated markup that follows.
      const closeIdx = html.indexOf(closeTag, idx);
      if (closeIdx !== -1) fragments.push(html.slice(idx, closeIdx + closeTag.length));
    }
    idx = html.indexOf(marker, idx + marker.length);
  }
  return fragments;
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

  it("a mixed-status list renders each row's own correct date type and value independently, scoped to that row alone", () => {
    // Five rows, one per supported status, each with its own distinct
    // invoiceNumber/createdAt/issueDate/dueDate — every value below is
    // unique across every row and every field, so no row's own
    // assertions could be accidentally satisfied by a NEIGHBORING row's
    // text (the exact gap a whole-HTML assertion could miss).
    const rows: { id: string; status: ProjectInvoiceRow["status"]; invoiceNumber: string; badgeLabel: string; createdAt: Date; issueDate: Date; dueDate: Date }[] = [
      { id: "a", status: "DRAFT", invoiceNumber: "INV-MIX-DRAFT", badgeLabel: "Draft", createdAt: new Date("2026-01-01T00:00:00.000Z"), issueDate: new Date("2026-05-01T00:00:00.000Z"), dueDate: new Date("2026-05-15T00:00:00.000Z") },
      { id: "b", status: "SENT", invoiceNumber: "INV-MIX-SENT", badgeLabel: "Issued", createdAt: new Date("2026-02-02T00:00:00.000Z"), issueDate: new Date("2026-06-02T00:00:00.000Z"), dueDate: new Date("2026-06-16T00:00:00.000Z") },
      { id: "c", status: "OVERDUE", invoiceNumber: "INV-MIX-OVERDUE", badgeLabel: "Overdue", createdAt: new Date("2026-03-03T00:00:00.000Z"), issueDate: new Date("2026-07-03T00:00:00.000Z"), dueDate: new Date("2026-07-17T00:00:00.000Z") },
      { id: "d", status: "PAID", invoiceNumber: "INV-MIX-PAID", badgeLabel: "Paid", createdAt: new Date("2026-04-04T00:00:00.000Z"), issueDate: new Date("2026-08-04T00:00:00.000Z"), dueDate: new Date("2026-08-18T00:00:00.000Z") },
      { id: "e", status: "CANCELLED", invoiceNumber: "INV-MIX-CANCELLED", badgeLabel: "Cancelled", createdAt: new Date("2026-05-05T00:00:00.000Z"), issueDate: new Date("2026-09-05T00:00:00.000Z"), dueDate: new Date("2026-09-19T00:00:00.000Z") },
    ];
    const html = renderTab(
      rows.map(({ id, status, invoiceNumber, createdAt, issueDate, dueDate }) =>
        invoiceRow({ id, status, invoiceNumber, createdAt, issueDate, dueDate }),
      ),
    );
    const fragments = topLevelFragments(html, "li");
    expect(fragments).toHaveLength(rows.length);

    rows.forEach((row, i) => {
      const fragment = fragments[i];
      // Confirms positional order matches the input order, so each
      // fragment is verified against its own row, not an assumption.
      expect(fragment).toContain(row.invoiceNumber);
      expect(fragment).toContain(row.badgeLabel);
      expect(fragment).toContain(`· Due ${docDate(row.dueDate)}`);

      if (row.status === "DRAFT") {
        expect(fragment).toContain("Created:");
        expect(fragment).toContain(createdDate(row.createdAt));
        expect(fragment).not.toContain(docDate(row.issueDate));
      } else {
        expect(fragment).toContain("Issue date:");
        expect(fragment).toContain(docDate(row.issueDate));
        expect(fragment).not.toContain(createdDate(row.createdAt));
      }

      // No OTHER row's own createdAt/issueDate/dueDate/invoiceNumber
      // leaked into this row's fragment.
      for (const other of rows) {
        if (other === row) continue;
        expect(fragment).not.toContain(other.invoiceNumber);
        expect(fragment).not.toContain(createdDate(other.createdAt));
        expect(fragment).not.toContain(docDate(other.issueDate));
        expect(fragment).not.toContain(docDate(other.dueDate));
      }
    });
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

  it("calls the real, canonical formatDateOnlyForDisplay — with its UTC-safe timeZone option and explicit en-US locale — for both issueDate and dueDate, never a bypassing reimplementation", () => {
    formatDateOnlyForDisplaySpy.mockClear();
    const issueDate = new Date("2026-08-21T00:00:00.000Z");
    const dueDate = new Date("2026-09-21T00:00:00.000Z");
    renderTab([invoiceRow({ status: "SENT", issueDate, dueDate })]);
    // A future regression that reverted to an inline, unpinned
    // `date.toLocaleDateString()` call would simply never invoke this
    // spy — failing here regardless of the test machine's own ambient
    // locale or timezone, unlike a literal-string comparison alone.
    expect(formatDateOnlyForDisplaySpy).toHaveBeenCalledWith(issueDate, "en-US");
    expect(formatDateOnlyForDisplaySpy).toHaveBeenCalledWith(dueDate, "en-US");
  });
});
