export type InvoiceDocumentDateField = "createdAt" | "issueDate";

/**
 * F1.1 — status-dependent document-date label. A DRAFT invoice has not
 * been issued yet, so the only meaningful date to show is when the draft
 * record was actually created (createdAt); every other status already
 * has a real document issue date (issueDate), frozen once the invoice
 * leaves DRAFT (see edit/actions.ts's own DRAFT-only edit guard).
 * Centralized here so the Project Hub and Client Hub Invoices tabs can't
 * independently drift apart on which field/label a given status maps to.
 */
export function getInvoiceDocumentDateField(status: string): { label: string; field: InvoiceDocumentDateField } {
  return status === "DRAFT" ? { label: "Created", field: "createdAt" } : { label: "Issue date", field: "issueDate" };
}
