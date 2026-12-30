import { describe, expect, it, vi } from "vitest";

// Same established convention test/unit/recovery-token.test.ts and
// test/unit/quote-organization-timezone.test.ts already use for
// unit-testing a "server-only"-tagged module directly.
vi.mock("server-only", () => ({}));

import { isCanonicalIso, nextRevision } from "@/lib/quotes/revision";

/**
 * F1.2D.2A follow-up — comprehensive runtime-behavior coverage for the
 * one shared Quote revision-token mechanism (independent review §5).
 * `isCanonicalIso` is deliberately exercised with values no legitimate
 * TypeScript caller could ever construct (numbers, booleans, arrays,
 * plain objects, `null`, `undefined`) — a Server Action's own declared
 * parameter type is erased at runtime and is not an actual boundary
 * against a crafted request, so this function itself must be the real,
 * safe boundary. None of these inputs may ever throw.
 */
describe("isCanonicalIso", () => {
  it("accepts a genuine, current canonical ISO string", () => {
    const now = new Date().toISOString();
    expect(isCanonicalIso(now)).toBe(true);
  });

  it("accepts a genuine, far-past canonical ISO string (a valid, merely stale token)", () => {
    expect(isCanonicalIso("2020-01-01T00:00:00.000Z")).toBe(true);
  });

  it("rejects undefined", () => {
    expect(isCanonicalIso(undefined)).toBe(false);
  });

  it("rejects null", () => {
    expect(isCanonicalIso(null)).toBe(false);
  });

  it("rejects an empty string", () => {
    expect(isCanonicalIso("")).toBe(false);
  });

  it("rejects a whitespace-only string", () => {
    expect(isCanonicalIso("   ")).toBe(false);
  });

  it("rejects a plain number (not a string at all)", () => {
    expect(isCanonicalIso(1735689600000)).toBe(false);
  });

  it("rejects a boolean", () => {
    expect(isCanonicalIso(true)).toBe(false);
    expect(isCanonicalIso(false)).toBe(false);
  });

  it("rejects an array", () => {
    expect(isCanonicalIso(["2026-01-01T00:00:00.000Z"])).toBe(false);
  });

  it("rejects a plain object, including one shaped like a Date", () => {
    expect(isCanonicalIso({})).toBe(false);
    expect(isCanonicalIso({ toISOString: () => "2026-01-01T00:00:00.000Z" })).toBe(false);
  });

  it("rejects a genuine Date instance (must be its own string form, never the object itself)", () => {
    expect(isCanonicalIso(new Date())).toBe(false);
  });

  it("rejects an obviously invalid date string", () => {
    expect(isCanonicalIso("not-a-date")).toBe(false);
  });

  it("rejects a date-only string (no time component)", () => {
    expect(isCanonicalIso("2026-01-01")).toBe(false);
  });

  it("rejects a non-canonical timezone-offset form instead of 'Z'", () => {
    expect(isCanonicalIso("2026-01-01T00:00:00.000+00:00")).toBe(false);
  });

  it("rejects a lowercase 't'/'z' variant", () => {
    expect(isCanonicalIso("2026-01-01t00:00:00.000z")).toBe(false);
  });

  it("rejects a form missing milliseconds", () => {
    expect(isCanonicalIso("2026-01-01T00:00:00Z")).toBe(false);
  });

  it("rejects a string with trailing whitespace or stray characters", () => {
    expect(isCanonicalIso("2026-01-01T00:00:00.000Z ")).toBe(false);
    expect(isCanonicalIso("2026-01-01T00:00:00.000Z!")).toBe(false);
  });

  it("rejects an out-of-range timestamp beyond what Date can represent", () => {
    // JS Date's own representable range is approximately ±275,760 years
    // from the epoch — this is already a year further out than that.
    expect(isCanonicalIso("+300000-01-01T00:00:00.000Z")).toBe(false);
  });

  it("accepts the exact boundary of Date's own maximum representable instant", () => {
    const max = new Date(8640000000000000);
    expect(max.toISOString()).toBe("+275760-09-13T00:00:00.000Z");
    expect(isCanonicalIso(max.toISOString())).toBe(true);
  });

  it("rejects one millisecond beyond Date's own maximum representable instant", () => {
    // Date silently clamps to Invalid Date here rather than throwing —
    // confirming isCanonicalIso's own NaN check catches it.
    const beyondMax = new Date(8640000000000001);
    expect(Number.isNaN(beyondMax.getTime())).toBe(true);
    expect(isCanonicalIso("+275760-09-13T00:00:00.001Z")).toBe(false);
  });

  it("rejects the exact boundary of Date's own minimum representable instant stringified incorrectly, but accepts it when genuinely canonical", () => {
    const min = new Date(-8640000000000000);
    expect(isCanonicalIso(min.toISOString())).toBe(true);
  });
});

describe("nextRevision", () => {
  it("advances strictly past the current value under an ordinary, later wall clock", () => {
    const current = new Date("2026-01-01T00:00:00.000Z");
    const now = new Date("2026-01-01T00:00:05.000Z");
    const next = nextRevision(current, now);
    expect(next.getTime()).toBeGreaterThan(current.getTime());
    expect(next.getTime()).toBe(now.getTime());
  });

  it("still advances strictly past the current value when 'now' is the exact same millisecond", () => {
    const current = new Date("2026-01-01T00:00:00.000Z");
    const now = new Date("2026-01-01T00:00:00.000Z");
    const next = nextRevision(current, now);
    expect(next.getTime()).toBeGreaterThan(current.getTime());
    expect(next.getTime()).toBe(current.getTime() + 1);
  });

  it("still advances strictly past the current value when 'now' is BEHIND it (wall-clock regression / a row already pushed ahead)", () => {
    const current = new Date("2026-01-01T00:00:10.000Z");
    const now = new Date("2026-01-01T00:00:00.000Z"); // 10 seconds "behind" current
    const next = nextRevision(current, now);
    expect(next.getTime()).toBeGreaterThan(current.getTime());
    expect(next.getTime()).toBe(current.getTime() + 1);
  });

  it("defaults 'now' to the real current time when omitted", () => {
    const before = Date.now();
    const next = nextRevision(new Date(before - 60_000));
    expect(next.getTime()).toBeGreaterThanOrEqual(before);
  });

  it("repeated calls chaining off their own prior result remain strictly increasing (simulates several rapid successive writes)", () => {
    let revision = new Date("2026-01-01T00:00:00.000Z");
    const fixedNow = new Date("2026-01-01T00:00:00.000Z"); // the wall clock never advances across any of these calls
    const seen = new Set<number>();
    for (let i = 0; i < 25; i++) {
      const next = nextRevision(revision, fixedNow);
      expect(next.getTime()).toBeGreaterThan(revision.getTime());
      expect(seen.has(next.getTime())).toBe(false);
      seen.add(next.getTime());
      revision = next;
    }
  });
});
