import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Prisma } from "@/generated/prisma/client";
import { ClientInvoicesTab } from "@/app/(dashboard)/clients/[id]/invoices-tab";
import type { ClientInvoiceRow } from "@/app/(dashboard)/clients/[id]/profile-query";

// F1.1 follow-up — a passthrough spy on the real formatter (never a
// fake implementation: `mockImplementation(actual.formatDateOnlyForDisplay)`
// delegates to it, so every other assertion in this file still sees
// its true return value). Lets one test assert the component actually
// calls this canonical, UTC-safe formatter for issueDate/dueDate — the
// only way to detect a future regression that bypasses it in every
// environment, including a CI runner whose own ambient timezone
// already happens to be UTC, where a literal-string comparison alone
// would not notice a dropped UTC pin (see
// date-only-timezone-isolation.test.ts's own header comment for the
// full rationale).
const { formatDateOnlyForDisplaySpy } = vi.hoisted(() => ({ formatDateOnlyForDisplaySpy: vi.fn() }));
vi.mock("@/lib/invoices/date-only", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/invoices/date-only")>();
  formatDateOnlyForDisplaySpy.mockImplementation(actual.formatDateOnlyForDisplay);
  return { ...actual, formatDateOnlyForDisplay: formatDateOnlyForDisplaySpy };
});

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

// F1.1 follow-up — formatDate() (issueDate/dueDate) previously called
// the bare, unpinned `date.toLocaleDateString()`, which renders a
// date-only value (always midnight UTC) in the CALLER's own ambient
// timezone: confirmed directly (TZ=America/Los_Angeles node -e
// "new Date('2026-08-21T00:00:00.000Z').toLocaleDateString()") that
// this rolled back to the PREVIOUS calendar day. Fixed to reuse the
// established UTC-safe date-only formatter with the same explicit
// "en-US" pin as InvoiceCreatedDate's own formatting, so Created/Issue
// date/Due never mix digit order within one list. Both helpers below
// now share the identical formula for that reason — kept as two names
// for call-site clarity.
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
 * HTML fragment — see project-invoices-tab-status-label.test.tsx's own
 * identical helper for the full rationale. Used here for BOTH the
 * desktop <tr> rows and the mobile RecordCard <li> cards, which this
 * component always renders simultaneously (only CSS hides one or the
 * other per viewport) — scoping separately to each confirms both
 * representations, not just whichever one a loose global check would
 * have happened to match.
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
      // end-of-string would swallow any unrelated markup that follows
      // (e.g. a second, later-rendered list using a different tag).
      const closeIdx = html.indexOf(closeTag, idx);
      if (closeIdx !== -1) fragments.push(html.slice(idx, closeIdx + closeTag.length));
    }
    idx = html.indexOf(marker, idx + marker.length);
  }
  return fragments;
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

  it("a mixed-status list renders each row's own correct date type and value independently, scoped to that row alone on both desktop and mobile", () => {
    // Five rows, one per supported status, each with its own distinct
    // invoiceNumber/createdAt/issueDate/dueDate — every value below is
    // unique across every row and every field, so no row's own
    // assertions could be accidentally satisfied by a NEIGHBORING row's
    // text (the exact gap a whole-HTML assertion could miss).
    const rows: { id: string; status: ClientInvoiceRow["status"]; invoiceNumber: string; badgeLabel: string; createdAt: Date; issueDate: Date; dueDate: Date }[] = [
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

    // Desktop: <tr> index 0 is the header row (hand-written in the
    // component's own JSX, not a data row) — the data rows start at 1.
    const trFragments = topLevelFragments(html, "tr").slice(1);
    expect(trFragments).toHaveLength(rows.length);

    // Mobile: RecordCard renders one <li> per invoice, nothing else.
    const cardFragments = topLevelFragments(html, "li");
    expect(cardFragments).toHaveLength(rows.length);

    for (const [representation, fragments] of [
      ["desktop <tr>", trFragments],
      ["mobile <li>", cardFragments],
    ] as const) {
      rows.forEach((row, i) => {
        const fragment = fragments[i];
        expect(fragment, `${representation} row ${i}`).toContain(row.invoiceNumber);
        expect(fragment, `${representation} row ${i}`).toContain(row.badgeLabel);
        expect(fragment, `${representation} row ${i}`).toContain(docDate(row.dueDate));

        if (row.status === "DRAFT") {
          expect(fragment, `${representation} row ${i}`).toContain("Created");
          expect(fragment, `${representation} row ${i}`).toContain(createdDate(row.createdAt));
          expect(fragment, `${representation} row ${i}`).not.toContain(docDate(row.issueDate));
        } else {
          expect(fragment, `${representation} row ${i}`).toContain("Issue date");
          expect(fragment, `${representation} row ${i}`).toContain(docDate(row.issueDate));
          expect(fragment, `${representation} row ${i}`).not.toContain(createdDate(row.createdAt));
        }

        // No OTHER row's own createdAt/issueDate/dueDate/invoiceNumber
        // leaked into this row's fragment.
        for (const other of rows) {
          if (other === row) continue;
          expect(fragment, `${representation} row ${i} vs ${other.id}`).not.toContain(other.invoiceNumber);
          expect(fragment, `${representation} row ${i} vs ${other.id}`).not.toContain(createdDate(other.createdAt));
          expect(fragment, `${representation} row ${i} vs ${other.id}`).not.toContain(docDate(other.issueDate));
          expect(fragment, `${representation} row ${i} vs ${other.id}`).not.toContain(docDate(other.dueDate));
        }
      });
    }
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
    // A future regression that reverted to the original, unpinned
    // `date.toLocaleDateString()` call would simply never invoke this
    // spy — failing here regardless of the test machine's own ambient
    // locale or timezone, unlike a literal-string comparison alone.
    expect(formatDateOnlyForDisplaySpy).toHaveBeenCalledWith(issueDate, "en-US");
    expect(formatDateOnlyForDisplaySpy).toHaveBeenCalledWith(dueDate, "en-US");
  });
});
