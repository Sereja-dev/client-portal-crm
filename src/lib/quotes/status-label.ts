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
 * not just at typed badge call sites — including a genuinely malformed
 * or historical value, which must never crash or return anything but a
 * string.
 *
 * F1.2D.2 follow-up — a plain object-literal lookup (`OVERRIDES[status]`)
 * is unsafe for an arbitrary string key: `"constructor"`, `"toString"`,
 * `"__proto__"`, and `"hasOwnProperty"` each resolve through the
 * prototype chain to the corresponding Object.prototype member (a
 * function, or for `"__proto__"` an object) rather than `undefined`,
 * so `?? formatStatusLabel(status)` never runs for them — confirmed
 * directly: the lookup returned a function (or object) instead of a
 * string for all four. A direct equality check against the one real
 * override key sidesteps the prototype chain entirely — no lookup
 * object, no inherited property, ever. formatStatusLabel() itself is
 * already safe for any string input (it only calls string methods on
 * `status`, never an object lookup), so it is a safe, unconditional
 * fallback for every other value including these four.
 */
export function formatQuoteStatusLabel(status: string): string {
  return status === "SENT" ? "Issued" : formatStatusLabel(status);
}
