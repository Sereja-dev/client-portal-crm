export type QuoteDocumentDateField = "createdAt" | "issueDate";

/**
 * F1.2A — status-dependent document-date label, mirroring the Invoice
 * domain's own getInvoiceDocumentDateField() in shape only (no shared
 * import — Quote and Invoice status values are independently typed and
 * must stay free to diverge). A DRAFT Quote has not been issued yet, so
 * the only meaningful date to show is when the draft record was
 * actually created (createdAt); every other status (SENT/APPROVED/
 * DECLINED, plus the derived EXPIRED/CONVERTED) already has a real
 * document issue date (issueDate). Archive state is orthogonal to this
 * mapping — an archived Quote still maps by its own stored status.
 */
export function getQuoteDocumentDateField(status: string): { label: string; field: QuoteDocumentDateField } {
  return status === "DRAFT" ? { label: "Created", field: "createdAt" } : { label: "Issue date", field: "issueDate" };
}
