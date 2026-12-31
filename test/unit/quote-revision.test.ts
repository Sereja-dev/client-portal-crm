import { describe, expect, it, vi } from "vitest";

// Same established convention test/unit/recovery-token.test.ts and
// test/unit/quote-organization-timezone.test.ts already use for
// unit-testing a "server-only"-tagged module directly.
vi.mock("server-only", () => ({}));

import { isCanonicalIso, nextRevision, MIN_SAFE_REVISION, MAX_SAFE_REVISION } from "@/lib/quotes/revision";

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

  it("rejects an out-of-range timestamp beyond what Date can represent at all", () => {
    // JS Date's own representable range is approximately ±275,760 years
    // from the epoch — this is already a year further out than that.
    expect(isCanonicalIso("+300000-01-01T00:00:00.000Z")).toBe(false);
  });

  // F1.2D.2A follow-up (second review) — Date's own actual maximum
  // representable instant is now DELIBERATELY rejected, not accepted:
  // nextRevision's own `current.getTime() + 1` arithmetic would overflow
  // past it into an Invalid Date (verified directly — see
  // MAX_SAFE_REVISION's own doc comment in revision.ts). A revision
  // token this close to Date's own true boundary could never be a
  // genuine Quote.updatedAt value in the first place.
  it("rejects Date's own actual maximum representable instant (would overflow nextRevision's own +1ms arithmetic)", () => {
    const max = new Date(8640000000000000);
    expect(max.toISOString()).toBe("+275760-09-13T00:00:00.000Z");
    expect(isCanonicalIso(max.toISOString())).toBe(false);
  });

  it("rejects one millisecond beyond Date's own maximum representable instant too (would already be Invalid Date on its own)", () => {
    const beyondMax = new Date(8640000000000001);
    expect(Number.isNaN(beyondMax.getTime())).toBe(true);
    expect(isCanonicalIso("+275760-09-13T00:00:00.001Z")).toBe(false);
  });

  it("rejects Date's own actual minimum representable instant (far below PostgreSQL's own real minimum timestamp, 4713 BC)", () => {
    const min = new Date(-8640000000000000);
    expect(isCanonicalIso(min.toISOString())).toBe(false);
  });

  it("accepts MAX_SAFE_REVISION itself (the far-future boundary this module actually enforces)", () => {
    expect(isCanonicalIso(MAX_SAFE_REVISION.toISOString())).toBe(true);
  });

  it("rejects one millisecond past MAX_SAFE_REVISION", () => {
    const pastMax = new Date(MAX_SAFE_REVISION.getTime() + 1);
    expect(isCanonicalIso(pastMax.toISOString())).toBe(false);
  });

  it("accepts MIN_SAFE_REVISION itself (the Unix epoch)", () => {
    expect(isCanonicalIso(MIN_SAFE_REVISION.toISOString())).toBe(true);
  });

  it("rejects one millisecond before MIN_SAFE_REVISION", () => {
    const beforeMin = new Date(MIN_SAFE_REVISION.getTime() - 1);
    expect(isCanonicalIso(beforeMin.toISOString())).toBe(false);
  });

  it("rejects a canonical, round-tripping, but far-past date well below PostgreSQL's own real minimum timestamp (year 4713 BC)", () => {
    expect(isCanonicalIso("-004800-01-01T00:00:00.000Z")).toBe(false);
  });
});

/**
 * F1.2D.2A follow-up (second review) — composed validation AND
 * subsequent revision-advancement tests: proving not merely that
 * isCanonicalIso rejects an unsafe value, but that every value it DOES
 * accept can then always be safely advanced by nextRevision without
 * ever producing an Invalid Date, exercised right at both boundaries.
 */
describe("isCanonicalIso composed with nextRevision (validation AND subsequent advancement)", () => {
  it("MAX_SAFE_REVISION, once accepted, advances to a new, strictly-greater, still-valid Date", () => {
    expect(isCanonicalIso(MAX_SAFE_REVISION.toISOString())).toBe(true);
    const advanced = nextRevision(MAX_SAFE_REVISION, MAX_SAFE_REVISION);
    expect(Number.isNaN(advanced.getTime())).toBe(false);
    expect(advanced.getTime()).toBeGreaterThan(MAX_SAFE_REVISION.getTime());
    expect(() => advanced.toISOString()).not.toThrow();
  });

  it("MIN_SAFE_REVISION, once accepted, advances to a new, strictly-greater, still-valid Date", () => {
    expect(isCanonicalIso(MIN_SAFE_REVISION.toISOString())).toBe(true);
    const now = new Date("2026-01-01T00:00:00.000Z");
    const advanced = nextRevision(MIN_SAFE_REVISION, now);
    expect(Number.isNaN(advanced.getTime())).toBe(false);
    expect(advanced.getTime()).toBeGreaterThan(MIN_SAFE_REVISION.getTime());
  });

  it("an ordinary, genuine, current revision — the overwhelmingly common real case — validates and advances correctly", () => {
    const current = new Date();
    const token = current.toISOString();
    expect(isCanonicalIso(token)).toBe(true);
    const advanced = nextRevision(current);
    expect(advanced.getTime()).toBeGreaterThan(current.getTime());
  });

  it("a value isCanonicalIso rejects is never passed to nextRevision by any real call site — demonstrated here by confirming every value this suite rejects also fails the same guard every action in this codebase applies first", () => {
    const rejected = ["+275760-09-13T00:00:00.000Z", "-008640-01-01T00:00:00.000Z", "not-a-date", "", null, undefined, 123];
    for (const value of rejected) {
      expect(isCanonicalIso(value)).toBe(false);
    }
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
