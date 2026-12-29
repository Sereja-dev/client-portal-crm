import { afterEach, describe, expect, it, vi } from "vitest";

// Same established convention test/unit/recovery-token.test.ts already
// uses for unit-testing a "server-only"-tagged module directly.
vi.mock("server-only", () => ({}));

const { getOrganizationTimezoneMock } = vi.hoisted(() => ({
  getOrganizationTimezoneMock: vi.fn<(organizationId: string) => Promise<string | null>>(),
}));

vi.mock("@/lib/calendar-events/queries", () => ({
  getOrganizationTimezone: getOrganizationTimezoneMock,
}));

import { logIfOrganizationTimezoneUnusable, resolveQuoteOrganizationTimezone } from "@/lib/quotes/organization-timezone";

/**
 * F1.2C pre-push hardening §4 — the diagnostic wrapper around the
 * shared getOrganizationTimezone(). Mocks that shared function directly
 * (its own DB-backed behavior is Calendar Events' concern, already
 * covered elsewhere) so these tests exercise only the one thing this
 * module adds: the bounded, non-identifying console.warn.
 */
describe("logIfOrganizationTimezoneUnusable", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("warns exactly once for a present but unusable timezone", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    logIfOrganizationTimezoneUnusable("Not/AZone");
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it("never logs the organizationId or the stored value itself", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    logIfOrganizationTimezoneUnusable("Not/AZone");
    const loggedArgs = warnSpy.mock.calls.flat();
    expect(loggedArgs.some((arg) => typeof arg === "string" && arg.includes("Not/AZone"))).toBe(false);
  });

  it("does not warn for a missing, null, or empty value (the ordinary 'no profile yet' case)", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    logIfOrganizationTimezoneUnusable(undefined);
    logIfOrganizationTimezoneUnusable(null);
    logIfOrganizationTimezoneUnusable("");
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("does not warn for a usable timezone, including a legacy alias absent from supportedValuesOf", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    logIfOrganizationTimezoneUnusable("Asia/Bangkok");
    logIfOrganizationTimezoneUnusable("US/Pacific");
    logIfOrganizationTimezoneUnusable("UTC");
    expect(warnSpy).not.toHaveBeenCalled();
  });
});

describe("resolveQuoteOrganizationTimezone", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    getOrganizationTimezoneMock.mockReset();
  });

  it("returns getOrganizationTimezone's own value unchanged, and warns when it is unusable", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    getOrganizationTimezoneMock.mockResolvedValue("Not/AZone");

    const result = await resolveQuoteOrganizationTimezone("11111111-1111-1111-1111-111111111111");

    expect(result).toBe("Not/AZone");
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it("returns a usable value unchanged, with no warning", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    getOrganizationTimezoneMock.mockResolvedValue("America/Los_Angeles");

    const result = await resolveQuoteOrganizationTimezone("11111111-1111-1111-1111-111111111111");

    expect(result).toBe("America/Los_Angeles");
    expect(warnSpy).not.toHaveBeenCalled();
  });
});
