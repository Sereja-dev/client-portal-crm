import type { SearchableSelectOption } from "@/components/ui/searchable-select";

/**
 * Timezone searchable-select adoption — the thin options builder
 * mirroring `src/lib/invoices/currency-select-options.ts`'s own shape,
 * minus that module's "popular codes first" grouping: the user
 * explicitly asked for plain zone identifiers, no grouping, no offset
 * labels. `getSupportedTimezones()` already returns a sorted, deduped
 * list (see src/lib/validation/company-profile.ts), so this is a pure,
 * order-preserving `{ value, label }` mapping — it never drops, adds,
 * renames, or reorders a zone.
 */
export function buildTimezoneOptions(supportedTimezones: readonly string[]): SearchableSelectOption[] {
  return supportedTimezones.map((tz) => ({ value: tz, label: tz }));
}
