import { formatStatusLabel } from "@/lib/format";

/**
 * F1.2D.2 — the Quote-specific status label override, mirroring
 * Invoice's own identical precedent exactly (src/lib/invoices/
 * status-label.ts: "The UI label is 'Issued'" for the SENT enum value
 * — the enum value itself stays SENT, zero schema/migration churn for
 * a label change). The persisted QuoteStatus.SENT value is unchanged;
 * only the displayed text changes, because the application does not
 * currently send an email when a Quote is marked SENT (see
 * sendQuoteAction's own doc comment) — "Sent" implied a communication
 * that never happened.
 *
 * Accepts a plain `string` (not narrowed to QuoteStatusValue) so it can
 * be safely applied at metadata-driven call sites (Activity formatter),
 * not just at typed badge call sites.
 */
const QUOTE_STATUS_LABEL_OVERRIDES: Readonly<Partial<Record<string, string>>> = {
  SENT: "Issued",
};

export function formatQuoteStatusLabel(status: string): string {
  return QUOTE_STATUS_LABEL_OVERRIDES[status] ?? formatStatusLabel(status);
}
