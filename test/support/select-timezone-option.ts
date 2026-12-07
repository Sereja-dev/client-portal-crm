import type { Page } from "@playwright/test";

/**
 * Timezone searchable-select adoption — the Time zone field on Company
 * Settings is no longer a native `<select>` (see
 * `src/components/ui/searchable-select.tsx` and
 * `src/components/organization-setup/timezone-select.tsx`); Playwright's
 * own `.selectOption()` only targets a real `<select>` element, so every
 * E2E spec that previously drove Time zone that way needs this
 * equivalent sequence instead: focus the field (opens the listbox),
 * type the exact zone identifier to filter down to it, then click the
 * matching option. Mirrors `test/support/select-currency-option.ts`'s
 * own shape, with one real, concrete difference confirmed by actually
 * hitting it while writing this feature's own tests: that helper's
 * plain `page.getByLabel(label)` is safe for Currency only because its
 * open-listbox `aria-label` ("Search currencies…") never contains the
 * word "Currency" as a substring. The Time zone field's own open-listbox
 * `aria-label` ("Search time zones…") DOES contain "Time zone" as a
 * case-insensitive substring once the listbox is open (the exact
 * ambiguity class `test/support/select-searchable-option.ts`'s own
 * header comment already documents for a different field) — `getByLabel`
 * then resolves to both the input and the listbox, a real strict-mode
 * violation observed directly, not a hypothetical. Scoping to
 * `getByRole("combobox", ...)`, the same fix that module already uses,
 * resolves it without needing any change to the shared component itself.
 */
export async function selectTimezoneOption(page: Page, label: string, zone: string): Promise<void> {
  const field = page.getByRole("combobox", { name: label });
  await field.click();
  await field.fill(zone);
  await page.getByRole("option", { name: zone, exact: true }).click();
}
