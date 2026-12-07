import { describe, expect, it } from "vitest";
import { buildTimezoneOptions } from "@/lib/organization-setup/timezone-select-options";
import { getSupportedTimezones } from "@/lib/validation/company-profile";

/**
 * Timezone searchable-select adoption — buildTimezoneOptions() is a
 * pure, order-preserving mapping with no grouping (unlike
 * buildOrderedCurrencyOptions, which the user explicitly asked NOT to
 * mirror for Timezone) and no offset labels — this just confirms it
 * never drops, adds, renames, or reorders a zone.
 */
describe("buildTimezoneOptions", () => {
  it("maps every supported timezone to an identical { value, label } pair, in the same order", () => {
    const timezones = getSupportedTimezones();
    const options = buildTimezoneOptions(timezones);
    expect(options).toEqual(timezones.map((tz) => ({ value: tz, label: tz })));
  });

  it("never drops or adds a zone relative to its input", () => {
    const timezones = getSupportedTimezones();
    const options = buildTimezoneOptions(timezones);
    expect(options.map((option) => option.value)).toEqual([...timezones]);
  });

  it("returns an empty array for an empty input, never throwing", () => {
    expect(buildTimezoneOptions([])).toEqual([]);
  });
});
