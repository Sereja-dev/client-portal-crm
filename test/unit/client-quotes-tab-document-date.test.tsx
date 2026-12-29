import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Prisma } from "@/generated/prisma/client";
import { ClientQuotesTab } from "@/app/(dashboard)/clients/[id]/quotes-tab";
import type { ClientQuoteRow } from "@/app/(dashboard)/clients/[id]/profile-query";

// F1.2A/B — the same passthrough-spy convention already established in
// client-invoices-tab-document-date.test.tsx: never a fake
// implementation (`mockImplementation(actual.formatDateOnlyForDisplay)`
// delegates to the real one), so every other assertion in this file
// still sees its true return value. Lets one test assert the component
// actually calls this canonical, UTC-safe formatter for issueDate/
// validUntil — the only way to detect a future regression that bypasses
// it in every environment, including a CI runner whose own ambient
// timezone already happens to be UTC.
const { formatDateOnlyForDisplaySpy } = vi.hoisted(() => ({ formatDateOnlyForDisplaySpy: vi.fn() }));
vi.mock("@/lib/invoices/date-only", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/invoices/date-only")>();
  formatDateOnlyForDisplaySpy.mockImplementation(actual.formatDateOnlyForDisplay);
  return { ...actual, formatDateOnlyForDisplay: formatDateOnlyForDisplaySpy };
});

const NOW = new Date("2026-06-15T12:00:00.000Z");

function quoteRow(overrides: Partial<ClientQuoteRow> = {}): ClientQuoteRow {
  return {
    id: "33333333-3333-3333-3333-333333333333",
    number: "Q-1000",
    title: null,
    status: "SENT",
    convertedInvoiceId: null,
    total: new Prisma.Decimal("250.00"),
    currency: "USD",
    issueDate: new Date("2026-01-01T00:00:00.000Z"),
    // Deliberately distinct from issueDate — a fixture where both fields
    // happened to be equal could pass even if the component picked the
    // wrong one.
    createdAt: new Date("2025-12-01T00:00:00.000Z"),
    validUntil: null,
    archivedAt: null,
    ...overrides,
  };
}

function renderTab(quotes: ClientQuoteRow[]): string {
  return renderToStaticMarkup(
    <ClientQuotesTab clientId="client-1" quotes={quotes} organizationTimezone={null} now={NOW} />,
  );
}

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
 * HTML fragment, bounded by that element's own matching close tag —
 * see client-invoices-tab-document-date.test.tsx's own identical
 * helper for the full rationale.
 */
function topLevelFragments(html: string, tagName: string): string[] {
  const marker = `<${tagName}`;
  const closeTag = `</${tagName}>`;
  const fragments: string[] = [];
  let idx = html.indexOf(marker);
  while (idx !== -1) {
    const nextChar = html[idx + marker.length];
    if (nextChar === " " || nextChar === ">") {
      const closeIdx = html.indexOf(closeTag, idx);
      if (closeIdx !== -1) fragments.push(html.slice(idx, closeIdx + closeTag.length));
    }
    idx = html.indexOf(marker, idx + marker.length);
  }
  return fragments;
}

describe("ClientQuotesTab — document date column header", () => {
  it("the desktop table's own column header reads the neutral 'Date', never the unconditional 'Issued'", () => {
    const html = renderTab([quoteRow({ status: "DRAFT" })]);
    expect(html).toContain(">Date<");
    expect(html).not.toContain(">Issued<");
  });
});

describe("ClientQuotesTab — draft creation date vs. document issue date (F1.2A)", () => {
  it("DRAFT: both the desktop cell and the mobile field pair the label 'Created' with the actual createdAt, never the issueDate", () => {
    const createdAt = new Date("2025-10-01T00:00:00.000Z");
    const issueDate = new Date("2026-04-20T00:00:00.000Z");
    const html = renderTab([quoteRow({ status: "DRAFT", createdAt, issueDate })]);
    expect(html).toContain("Created");
    expect(html).toContain(createdDate(createdAt));
    expect(html).not.toContain(docDate(issueDate));
    expect(html).not.toContain("Issue date");
    expect(html.match(/Created/g)?.length).toBe(2);
  });

  it("DRAFT with a future issueDate still displays the real (past) creation date, never the future document date", () => {
    const createdAt = new Date("2026-01-15T00:00:00.000Z");
    const futureIssueDate = new Date("2027-09-01T00:00:00.000Z");
    const html = renderTab([quoteRow({ status: "DRAFT", createdAt, issueDate: futureIssueDate })]);
    expect(html).toContain(createdDate(createdAt));
    expect(html).not.toContain(docDate(futureIssueDate));
  });

  it("DRAFT with a past validUntil still displays Created/createdAt for its own date field, and the past validUntil unmodified — the lifecycle status stays DRAFT, never auto-derived", () => {
    const createdAt = new Date("2026-03-01T00:00:00.000Z");
    const pastValidUntil = new Date("2020-01-06T00:00:00.000Z");
    const html = renderTab([quoteRow({ status: "DRAFT", createdAt, validUntil: pastValidUntil })]);
    expect(html).toContain("Created");
    expect(html).toContain(createdDate(createdAt));
    expect(html).toContain(docDate(pastValidUntil));
    expect(html).toContain("Draft");
    expect(html).not.toContain("Expired");
  });

  it("a reopened quote (back to DRAFT after being SENT) displays Created/createdAt again, never the document issueDate — createdAt, issueDate and validUntil are three deliberately distinct values here, so a swapped date-field selection could not coincidentally pass", () => {
    const createdAt = new Date("2026-01-01T00:00:00.000Z");
    // The quote's own document dates from when it was previously SENT —
    // genuinely distinct from createdAt and from each other, and still
    // present on the row (reopening clears neither).
    const issueDate = new Date("2026-02-15T00:00:00.000Z");
    const validUntil = new Date("2026-03-01T00:00:00.000Z");
    const html = renderTab([quoteRow({ status: "DRAFT", createdAt, issueDate, validUntil })]);

    const trFragments = topLevelFragments(html, "tr").slice(1);
    const cardFragments = topLevelFragments(html, "li");
    expect(trFragments).toHaveLength(1);
    expect(cardFragments).toHaveLength(1);

    for (const [representation, fragment] of [
      ["desktop <tr>", trFragments[0]],
      ["mobile <li>", cardFragments[0]],
    ] as const) {
      expect(fragment, representation).toContain("Created");
      expect(fragment, representation).toContain(createdDate(createdAt));
      expect(fragment, representation).toContain("Draft");
      expect(fragment, representation).not.toContain("Issue date");
      expect(fragment, representation).not.toContain(docDate(issueDate));
      // validUntil is shown in its own, separate field regardless of
      // status — reopening must not hide or blank it out.
      expect(fragment, representation).toContain(docDate(validUntil));
    }
  });

  it("SENT: both the desktop cell and the mobile field pair the label 'Issue date' with the actual issueDate, never createdAt, and the status badge reads 'Issued' (F1.2D.2 — the persisted enum stays SENT, only the displayed label changed)", () => {
    const createdAt = new Date("2026-06-10T00:00:00.000Z");
    const issueDate = new Date("2026-08-21T00:00:00.000Z");
    const html = renderTab([quoteRow({ status: "SENT", createdAt, issueDate, validUntil: new Date("2099-01-01T00:00:00.000Z") })]);
    expect(html).toContain("Issue date");
    expect(html).toContain(docDate(issueDate));
    expect(html).not.toContain(createdDate(createdAt));
    expect(html).toContain("Issued");
    expect(html).not.toContain(">Created<");
    expect(html.match(/Issue date/g)?.length).toBe(2);
  });

  it("APPROVED and DECLINED both pair 'Issue date' with the actual issueDate and their own correct status badge, never 'Created'", () => {
    const createdAt = new Date("2026-01-01T00:00:00.000Z");
    const issueDate = new Date("2026-02-14T00:00:00.000Z");
    const cases: { status: ClientQuoteRow["status"]; badgeLabel: string }[] = [
      { status: "APPROVED", badgeLabel: "Approved" },
      { status: "DECLINED", badgeLabel: "Declined" },
    ];
    for (const { status, badgeLabel } of cases) {
      const html = renderTab([quoteRow({ status, createdAt, issueDate })]);
      expect(html).toContain("Issue date");
      expect(html).toContain(docDate(issueDate));
      expect(html).not.toContain(createdDate(createdAt));
      expect(html).toContain(badgeLabel);
    }
  });

  it("derived EXPIRED (a SENT quote whose validUntil has passed) pairs 'Issue date' with issueDate and shows the Expired badge, never 'Created'", () => {
    const createdAt = new Date("2025-01-01T00:00:00.000Z");
    const issueDate = new Date("2025-02-01T00:00:00.000Z");
    const validUntil = new Date("2020-01-01T00:00:00.000Z");
    const html = renderTab([quoteRow({ status: "SENT", createdAt, issueDate, validUntil })]);
    expect(html).toContain("Issue date");
    expect(html).toContain(docDate(issueDate));
    expect(html).not.toContain(createdDate(createdAt));
    expect(html).toContain("Expired");
  });

  it("derived CONVERTED (an APPROVED quote with a linked Invoice) pairs 'Issue date' with issueDate and shows the Converted badge, never 'Created'", () => {
    const createdAt = new Date("2025-03-01T00:00:00.000Z");
    const issueDate = new Date("2025-04-01T00:00:00.000Z");
    const html = renderTab([
      quoteRow({ status: "APPROVED", createdAt, issueDate, convertedInvoiceId: "44444444-4444-4444-4444-444444444444" }),
    ]);
    expect(html).toContain("Issue date");
    expect(html).toContain(docDate(issueDate));
    expect(html).not.toContain(createdDate(createdAt));
    expect(html).toContain("Converted");
  });

  it("preserves the existing Valid until column/field exactly, independent of status, for both a DRAFT 'Created' row and an issued 'Issue date' row", () => {
    const validUntil = new Date("2026-09-21T00:00:00.000Z");
    const draftHtml = renderTab([
      quoteRow({ status: "DRAFT", createdAt: new Date("2026-08-01T00:00:00.000Z"), validUntil }),
    ]);
    expect(draftHtml).toContain(docDate(validUntil));
    const sentHtml = renderTab([
      quoteRow({ status: "SENT", issueDate: new Date("2026-08-21T00:00:00.000Z"), validUntil }),
    ]);
    expect(sentHtml).toContain(docDate(validUntil));
  });

  it("renders the placeholder dash, never a fabricated date, when validUntil is null — for both a DRAFT and an issued quote", () => {
    const draftHtml = renderTab([quoteRow({ status: "DRAFT", validUntil: null })]);
    expect(draftHtml).toContain("—");
    const sentHtml = renderTab([quoteRow({ status: "SENT", validUntil: null })]);
    expect(sentHtml).toContain("—");
  });
});

describe("ClientQuotesTab — archive visibility (F1.2 archive correction)", () => {
  it("an archived APPROVED quote shows both the 'Archived' indicator and the unchanged 'Approved' status badge — archive never replaces lifecycle status", () => {
    const html = renderTab([quoteRow({ status: "APPROVED", archivedAt: new Date("2026-05-01T00:00:00.000Z") })]);
    expect(html).toContain("Archived");
    expect(html).toContain("Approved");
    expect(html.match(/Archived/g)?.length).toBe(2); // desktop + mobile
  });

  it("an archived DRAFT quote shows both 'Archived' and 'Draft', and still shows Created/createdAt, never Issue date", () => {
    const createdAt = new Date("2026-01-10T00:00:00.000Z");
    const html = renderTab([quoteRow({ status: "DRAFT", createdAt, archivedAt: new Date("2026-05-01T00:00:00.000Z") })]);
    expect(html).toContain("Archived");
    expect(html).toContain("Draft");
    expect(html).toContain("Created");
    expect(html).toContain(createdDate(createdAt));
  });

  it("archived SENT, archived DECLINED, and an archived derived-EXPIRED quote each keep their own correct status badge alongside 'Archived'", () => {
    const archivedAt = new Date("2026-05-01T00:00:00.000Z");
    const cases: { status: ClientQuoteRow["status"]; validUntil: Date | null; badgeLabel: string }[] = [
      { status: "SENT", validUntil: new Date("2099-01-01T00:00:00.000Z"), badgeLabel: "Issued" },
      { status: "DECLINED", validUntil: null, badgeLabel: "Declined" },
      { status: "SENT", validUntil: new Date("2020-01-01T00:00:00.000Z"), badgeLabel: "Expired" },
    ];
    for (const { status, validUntil, badgeLabel } of cases) {
      const html = renderTab([quoteRow({ status, validUntil, archivedAt })]);
      expect(html).toContain("Archived");
      expect(html).toContain(badgeLabel);
    }
  });

  it("an active (non-archived) quote never shows the 'Archived' indicator", () => {
    const html = renderTab([quoteRow({ status: "APPROVED", archivedAt: null })]);
    expect(html).not.toContain("Archived");
  });

  it("a mixed list of active and archived records shows the indicator only on the archived rows, scoped per row on both desktop and mobile", () => {
    const rows: { id: string; number: string; status: ClientQuoteRow["status"]; archivedAt: Date | null }[] = [
      { id: "a", number: "Q-MIX-ACTIVE", status: "APPROVED", archivedAt: null },
      { id: "b", number: "Q-MIX-ARCHIVED", status: "APPROVED", archivedAt: new Date("2026-05-01T00:00:00.000Z") },
    ];
    const html = renderTab(rows.map(({ id, number, status, archivedAt }) => quoteRow({ id, number, status, archivedAt })));

    const trFragments = topLevelFragments(html, "tr").slice(1);
    const cardFragments = topLevelFragments(html, "li");
    expect(trFragments).toHaveLength(2);
    expect(cardFragments).toHaveLength(2);

    for (const fragments of [trFragments, cardFragments]) {
      expect(fragments[0]).not.toContain("Archived");
      expect(fragments[1]).toContain("Archived");
    }
  });
});

describe("ClientQuotesTab — mixed-status list, scoped per row (F1.2A/B)", () => {
  it("a mixed-status list renders each row's own correct date type and value independently, scoped to that row alone on both desktop and mobile", () => {
    const rows: { id: string; status: ClientQuoteRow["status"]; number: string; badgeLabel: string; createdAt: Date; issueDate: Date; validUntil: Date }[] = [
      { id: "a", status: "DRAFT", number: "Q-MIX-DRAFT", badgeLabel: "Draft", createdAt: new Date("2026-01-01T00:00:00.000Z"), issueDate: new Date("2026-05-01T00:00:00.000Z"), validUntil: new Date("2026-05-15T00:00:00.000Z") },
      { id: "b", status: "SENT", number: "Q-MIX-SENT", badgeLabel: "Issued", createdAt: new Date("2026-02-02T00:00:00.000Z"), issueDate: new Date("2026-06-02T00:00:00.000Z"), validUntil: new Date("2099-06-16T00:00:00.000Z") },
      { id: "c", status: "APPROVED", number: "Q-MIX-APPROVED", badgeLabel: "Approved", createdAt: new Date("2026-03-03T00:00:00.000Z"), issueDate: new Date("2026-07-03T00:00:00.000Z"), validUntil: new Date("2026-07-17T00:00:00.000Z") },
      { id: "d", status: "DECLINED", number: "Q-MIX-DECLINED", badgeLabel: "Declined", createdAt: new Date("2026-04-04T00:00:00.000Z"), issueDate: new Date("2026-08-04T00:00:00.000Z"), validUntil: new Date("2026-08-18T00:00:00.000Z") },
      { id: "e", status: "SENT", number: "Q-MIX-EXPIRED", badgeLabel: "Expired", createdAt: new Date("2026-05-05T00:00:00.000Z"), issueDate: new Date("2026-09-05T00:00:00.000Z"), validUntil: new Date("2020-09-19T00:00:00.000Z") },
    ];
    const html = renderTab(
      rows.map(({ id, status, number, createdAt, issueDate, validUntil }) =>
        quoteRow({ id, status, number, createdAt, issueDate, validUntil }),
      ),
    );

    const trFragments = topLevelFragments(html, "tr").slice(1);
    expect(trFragments).toHaveLength(rows.length);
    const cardFragments = topLevelFragments(html, "li");
    expect(cardFragments).toHaveLength(rows.length);

    for (const [representation, fragments] of [
      ["desktop <tr>", trFragments],
      ["mobile <li>", cardFragments],
    ] as const) {
      rows.forEach((row, i) => {
        const fragment = fragments[i];
        expect(fragment, `${representation} row ${i}`).toContain(row.number);
        expect(fragment, `${representation} row ${i}`).toContain(row.badgeLabel);
        expect(fragment, `${representation} row ${i}`).toContain(docDate(row.validUntil));

        if (row.status === "DRAFT") {
          expect(fragment, `${representation} row ${i}`).toContain("Created");
          expect(fragment, `${representation} row ${i}`).toContain(createdDate(row.createdAt));
          expect(fragment, `${representation} row ${i}`).not.toContain(docDate(row.issueDate));
        } else {
          expect(fragment, `${representation} row ${i}`).toContain("Issue date");
          expect(fragment, `${representation} row ${i}`).toContain(docDate(row.issueDate));
          expect(fragment, `${representation} row ${i}`).not.toContain(createdDate(row.createdAt));
        }

        for (const other of rows) {
          if (other === row) continue;
          expect(fragment, `${representation} row ${i} vs ${other.id}`).not.toContain(other.number);
          expect(fragment, `${representation} row ${i} vs ${other.id}`).not.toContain(createdDate(other.createdAt));
          expect(fragment, `${representation} row ${i} vs ${other.id}`).not.toContain(docDate(other.issueDate));
          expect(fragment, `${representation} row ${i} vs ${other.id}`).not.toContain(docDate(other.validUntil));
        }
      });
    }
  });

  it("before hydration (server render), a DRAFT's createdAt renders as a deterministic UTC calendar date — the same value a first client paint must match to avoid a React hydration mismatch", () => {
    const createdAt = new Date("2026-01-06T23:30:00.000Z"); // near UTC midnight
    const html = renderTab([quoteRow({ status: "DRAFT", createdAt })]);
    expect(html).toContain(createdDate(createdAt));
  });

  it("calls the real, canonical formatDateOnlyForDisplay — with its UTC-safe timeZone option and explicit en-US locale — for both issueDate and validUntil, never a bypassing reimplementation", () => {
    formatDateOnlyForDisplaySpy.mockClear();
    const issueDate = new Date("2026-08-21T00:00:00.000Z");
    const validUntil = new Date("2026-09-21T00:00:00.000Z");
    renderTab([quoteRow({ status: "SENT", issueDate, validUntil })]);
    expect(formatDateOnlyForDisplaySpy).toHaveBeenCalledWith(issueDate, "en-US");
    expect(formatDateOnlyForDisplaySpy).toHaveBeenCalledWith(validUntil, "en-US");
  });
});
