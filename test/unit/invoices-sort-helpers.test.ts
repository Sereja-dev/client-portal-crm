import { describe, expect, it } from "vitest";
import {
  buildInvoicesHref,
  nextInvoiceSortCombined,
  INVOICE_SORT_DEFAULT_DIRECTION,
  INVOICE_QUICK_FILTERS,
  INVOICE_SORT_FIELDS,
} from "@/app/(dashboard)/invoices/query";
import { formatInvoiceStatusLabel } from "@/lib/invoices/status-label";
import { INVOICE_STATUSES } from "@/lib/validation/invoice";

/**
 * Tables Improvement Slice A — the Invoice-specific sort/URL helpers
 * clickable headers and quick-filter chips build their own hrefs from.
 * Deliberately domain-owned (not inside the generic SortableHeader/
 * QuickFilterChips primitives themselves) — see those components' own
 * header comments for the "domain-independent logic in the primitive,
 * domain defaults in Invoice configuration" split this enforces.
 */

describe("buildInvoicesHref", () => {
  it("omits any falsy/undefined param entirely, never an empty query string value", () => {
    expect(buildInvoicesHref({ q: undefined, status: undefined, sort: "createdAt:desc" })).toBe(
      "/invoices?sort=createdAt%3Adesc",
    );
  });

  it("returns the bare path when every param is falsy", () => {
    expect(buildInvoicesHref({ q: undefined, status: undefined })).toBe("/invoices");
  });

  it("preserves every truthy param together", () => {
    const href = buildInvoicesHref({ q: "acme", status: "SENT", sort: "amount:asc" });
    expect(href).toBe("/invoices?q=acme&status=SENT&sort=amount%3Aasc");
  });

  it("never includes `page` unless explicitly passed — omitting it is how every call site resets pagination to page 1", () => {
    const href = buildInvoicesHref({ q: "acme", status: "SENT", sort: "amount:asc" });
    expect(href).not.toContain("page=");
  });
});

describe("nextInvoiceSortCombined", () => {
  it("clicking a DIFFERENT field always starts at that field's own established default direction", () => {
    expect(nextInvoiceSortCombined({ sortField: "createdAt", sortDir: "desc" }, "dueDate")).toBe("dueDate:asc");
    expect(nextInvoiceSortCombined({ sortField: "dueDate", sortDir: "asc" }, "createdAt")).toBe("createdAt:desc");
    expect(nextInvoiceSortCombined({ sortField: "createdAt", sortDir: "desc" }, "amount")).toBe("amount:desc");
  });

  it("clicking the CURRENTLY ACTIVE field toggles asc <-> desc — never a surprising tri-state cycle", () => {
    expect(nextInvoiceSortCombined({ sortField: "amount", sortDir: "desc" }, "amount")).toBe("amount:asc");
    expect(nextInvoiceSortCombined({ sortField: "amount", sortDir: "asc" }, "amount")).toBe("amount:desc");
  });

  it("every allowlisted field has its own established default direction", () => {
    for (const field of INVOICE_SORT_FIELDS) {
      expect(["asc", "desc"]).toContain(INVOICE_SORT_DEFAULT_DIRECTION[field]);
    }
  });

  it("default directions match the existing Sort-by dropdown's own established option ordering (Due date asc-first, Created desc-first, Amount desc-first)", () => {
    expect(INVOICE_SORT_DEFAULT_DIRECTION.dueDate).toBe("asc");
    expect(INVOICE_SORT_DEFAULT_DIRECTION.createdAt).toBe("desc");
    expect(INVOICE_SORT_DEFAULT_DIRECTION.amount).toBe("desc");
  });
});

describe("INVOICE_QUICK_FILTERS", () => {
  it("exposes exactly the four locked chips, in order: Draft, Issued, Overdue, Paid", () => {
    // Financial Consistency Slice F1 — the SENT chip's own label now reads
    // "Issued" (via formatInvoiceStatusLabel), matching the Status
    // dropdown's canonical invoice terminology instead of a second,
    // independently hard-coded "Sent" string. Its `status` value below is
    // completely unchanged.
    expect(INVOICE_QUICK_FILTERS.map((f) => f.label)).toEqual(["Draft", "Issued", "Overdue", "Paid"]);
  });

  it("each chip maps to exactly the matching persisted InvoiceStatus value — never a reinterpreted/derived concept", () => {
    expect(INVOICE_QUICK_FILTERS.map((f) => f.status)).toEqual(["DRAFT", "SENT", "OVERDUE", "PAID"]);
  });

  it("CANCELLED is never a quick-filter chip — it stays Status-dropdown-only, per the locked spec", () => {
    expect(INVOICE_QUICK_FILTERS.some((f) => f.status === "CANCELLED")).toBe(false);
  });

  it("Financial Consistency Slice F1 — every chip's own label is exactly formatInvoiceStatusLabel(status), the same canonical formatter the Status dropdown on this same page already uses — dropdown and chips can never drift into inconsistent terminology", () => {
    for (const filter of INVOICE_QUICK_FILTERS) {
      expect(filter.label).toBe(formatInvoiceStatusLabel(filter.status));
    }
  });

  it("Financial Consistency Slice F1 — clicking the Issued chip still builds an href that applies the real, internal status=SENT filter; the label change never touched the filter identifier, the query parameter, or the set of matching invoices", () => {
    const issuedFilter = INVOICE_QUICK_FILTERS.find((f) => f.label === "Issued")!;
    expect(issuedFilter.status).toBe("SENT");
    const href = buildInvoicesHref({ status: issuedFilter.status });
    expect(href).toBe("/invoices?status=SENT");
  });

  it("the Status dropdown's own full option set (every INVOICE_STATUSES value) uses the identical canonical label for SENT as the quick filter — never a second, drifted vocabulary", () => {
    const dropdownSentLabel = INVOICE_STATUSES.map((status) => formatInvoiceStatusLabel(status)).find(
      (_, i) => INVOICE_STATUSES[i] === "SENT",
    );
    const chipSentLabel = INVOICE_QUICK_FILTERS.find((f) => f.status === "SENT")!.label;
    expect(dropdownSentLabel).toBe("Issued");
    expect(chipSentLabel).toBe(dropdownSentLabel);
  });
});
