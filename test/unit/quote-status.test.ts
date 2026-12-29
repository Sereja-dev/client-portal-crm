import { describe, expect, it } from "vitest";
import { QuoteStatus } from "@/generated/prisma/enums";
import {
  isQuoteExpired,
  isQuoteConverted,
  isQuoteEditable,
  isQuoteApprovable,
  organizationCalendarDate,
  isUsableTimezone,
  isValidUntilPast,
} from "@/lib/quotes/status";

/**
 * Quotes / Estimates Phase 1 — the derived-status helpers
 * (src/lib/quotes/status.ts) are the single source of truth for
 * EXPIRED/CONVERTED semantics; neither is ever a stored QuoteStatus
 * value (see the enum's own test below).
 */

describe("QuoteStatus — canonical stored statuses", () => {
  it("10. are exactly DRAFT, SENT, APPROVED, DECLINED — no EXPIRED, no CONVERTED", () => {
    expect(Object.values(QuoteStatus).sort()).toEqual(["APPROVED", "DECLINED", "DRAFT", "SENT"].sort());
  });
});

describe("isQuoteExpired", () => {
  const now = new Date("2026-06-15T12:00:00Z");
  const future = new Date("2026-07-01T00:00:00Z");
  const past = new Date("2026-01-01T00:00:00Z");

  it("1. a DRAFT Quote is never expired, regardless of validUntil", () => {
    expect(isQuoteExpired({ status: "DRAFT", validUntil: past, now })).toBe(false);
  });

  it("2. a SENT Quote with a future validUntil is not expired", () => {
    expect(isQuoteExpired({ status: "SENT", validUntil: future, now })).toBe(false);
  });

  it("3. a SENT Quote with a past validUntil is expired", () => {
    expect(isQuoteExpired({ status: "SENT", validUntil: past, now })).toBe(true);
  });

  it("4. a SENT Quote with a null validUntil is never expired", () => {
    expect(isQuoteExpired({ status: "SENT", validUntil: null, now })).toBe(false);
  });

  it("5. an APPROVED Quote with a past validUntil is not treated as expired", () => {
    expect(isQuoteExpired({ status: "APPROVED", validUntil: past, now })).toBe(false);
  });

  it("a DECLINED Quote with a past validUntil is not treated as expired (only SENT can be)", () => {
    expect(isQuoteExpired({ status: "DECLINED", validUntil: past, now })).toBe(false);
  });

  it("defaults `now` to the real current time when omitted", () => {
    const farFuture = new Date(Date.now() + 1000 * 60 * 60 * 24 * 365);
    expect(isQuoteExpired({ status: "SENT", validUntil: farFuture })).toBe(false);
    const farPast = new Date(Date.now() - 1000 * 60 * 60 * 24 * 365);
    expect(isQuoteExpired({ status: "SENT", validUntil: farPast })).toBe(true);
  });
});

/**
 * F1.2C — the corrected organization-local-calendar-day boundary.
 * Every expected value below is an independently-reasoned fact about
 * IANA tzdata (cross-checked against this exact runtime's own ICU data
 * via disposable, non-production `Intl.DateTimeFormat`/`node -e` probes
 * before being hardcoded here — never computed by calling isQuoteExpired
 * or organizationCalendarDate itself), not a value derived from the
 * production code under test.
 */
describe("isQuoteExpired — organization-local calendar-day boundary (F1.2C)", () => {
  const validUntil = new Date("2026-01-15T00:00:00.000Z");

  it("the day before validUntil is never expired", () => {
    expect(isQuoteExpired({ status: "SENT", validUntil, organizationTimezone: "UTC", now: new Date("2026-01-14T23:59:59.999Z") })).toBe(false);
  });

  it("the very beginning of validUntil's own day (UTC) is not expired", () => {
    expect(isQuoteExpired({ status: "SENT", validUntil, organizationTimezone: "UTC", now: new Date("2026-01-15T00:00:00.000Z") })).toBe(false);
  });

  it("midday on validUntil's own day (UTC) is not expired", () => {
    expect(isQuoteExpired({ status: "SENT", validUntil, organizationTimezone: "UTC", now: new Date("2026-01-15T12:00:00.000Z") })).toBe(false);
  });

  it("the final millisecond of validUntil's own day (UTC) is still not expired", () => {
    expect(isQuoteExpired({ status: "SENT", validUntil, organizationTimezone: "UTC", now: new Date("2026-01-15T23:59:59.999Z") })).toBe(false);
  });

  it("the exact beginning of the next day (UTC) is expired", () => {
    expect(isQuoteExpired({ status: "SENT", validUntil, organizationTimezone: "UTC", now: new Date("2026-01-16T00:00:00.000Z") })).toBe(true);
  });

  it("the day after validUntil (UTC) is expired", () => {
    expect(isQuoteExpired({ status: "SENT", validUntil, organizationTimezone: "UTC", now: new Date("2026-01-17T00:00:00.000Z") })).toBe(true);
  });

  // Asia/Bangkok (UTC+7, no DST) — the task's own explicit example.
  it("Asia/Bangkok: still valid at 16:59:59.999 UTC, expired at 17:00:00.000 UTC", () => {
    expect(
      isQuoteExpired({ status: "SENT", validUntil, organizationTimezone: "Asia/Bangkok", now: new Date("2026-01-15T16:59:59.999Z") }),
    ).toBe(false);
    expect(
      isQuoteExpired({ status: "SENT", validUntil, organizationTimezone: "Asia/Bangkok", now: new Date("2026-01-15T17:00:00.000Z") }),
    ).toBe(true);
  });

  // America/Los_Angeles (UTC-8 in January, standard time) — the task's own explicit example.
  it("America/Los_Angeles: still valid at 07:59:59.999 UTC the next day, expired at 08:00:00.000 UTC", () => {
    expect(
      isQuoteExpired({ status: "SENT", validUntil, organizationTimezone: "America/Los_Angeles", now: new Date("2026-01-16T07:59:59.999Z") }),
    ).toBe(false);
    expect(
      isQuoteExpired({ status: "SENT", validUntil, organizationTimezone: "America/Los_Angeles", now: new Date("2026-01-16T08:00:00.000Z") }),
    ).toBe(true);
  });

  // Asia/Tokyo (UTC+9, no DST) — independently verified: Tokyo's own
  // "2026-06-15" local day runs from 2026-06-14T15:00:00.000Z through
  // 2026-06-15T14:59:59.999Z.
  it("Asia/Tokyo: still valid at 14:59:59.999 UTC, expired at 15:00:00.000 UTC", () => {
    const tokyoValidUntil = new Date("2026-06-15T00:00:00.000Z");
    expect(
      isQuoteExpired({ status: "SENT", validUntil: tokyoValidUntil, organizationTimezone: "Asia/Tokyo", now: new Date("2026-06-15T14:59:59.999Z") }),
    ).toBe(false);
    expect(
      isQuoteExpired({ status: "SENT", validUntil: tokyoValidUntil, organizationTimezone: "Asia/Tokyo", now: new Date("2026-06-15T15:00:00.000Z") }),
    ).toBe(true);
  });

  // Europe/London (BST, UTC+1, in June) — independently verified:
  // London's own "2026-06-15" local day runs from 2026-06-14T23:00:00.000Z
  // through 2026-06-15T22:59:59.999Z.
  it("Europe/London (BST): still valid at 22:59:59.999 UTC, expired at 23:00:00.000 UTC", () => {
    const londonValidUntil = new Date("2026-06-15T00:00:00.000Z");
    expect(
      isQuoteExpired({ status: "SENT", validUntil: londonValidUntil, organizationTimezone: "Europe/London", now: new Date("2026-06-15T22:59:59.999Z") }),
    ).toBe(false);
    expect(
      isQuoteExpired({ status: "SENT", validUntil: londonValidUntil, organizationTimezone: "Europe/London", now: new Date("2026-06-15T23:00:00.000Z") }),
    ).toBe(true);
  });

  it("month transition (UTC): Jan 31 is valid through its own day, expired the moment Feb 1 begins", () => {
    const endOfJanuary = new Date("2026-01-31T00:00:00.000Z");
    expect(
      isQuoteExpired({ status: "SENT", validUntil: endOfJanuary, organizationTimezone: "UTC", now: new Date("2026-01-31T23:59:59.999Z") }),
    ).toBe(false);
    expect(
      isQuoteExpired({ status: "SENT", validUntil: endOfJanuary, organizationTimezone: "UTC", now: new Date("2026-02-01T00:00:00.000Z") }),
    ).toBe(true);
  });

  it("year transition (UTC): Dec 31 2026 is valid through its own day, expired the moment 2027 begins", () => {
    const endOfYear = new Date("2026-12-31T00:00:00.000Z");
    expect(
      isQuoteExpired({ status: "SENT", validUntil: endOfYear, organizationTimezone: "UTC", now: new Date("2026-12-31T23:59:59.999Z") }),
    ).toBe(false);
    expect(
      isQuoteExpired({ status: "SENT", validUntil: endOfYear, organizationTimezone: "UTC", now: new Date("2027-01-01T00:00:00.000Z") }),
    ).toBe(true);
  });

  it("leap day (UTC): Feb 29 2024 is valid through its own day, expired the moment Mar 1 begins", () => {
    const leapDay = new Date("2024-02-29T00:00:00.000Z");
    expect(isQuoteExpired({ status: "SENT", validUntil: leapDay, organizationTimezone: "UTC", now: new Date("2024-02-29T23:59:59.999Z") })).toBe(
      false,
    );
    expect(isQuoteExpired({ status: "SENT", validUntil: leapDay, organizationTimezone: "UTC", now: new Date("2024-03-01T00:00:00.000Z") })).toBe(
      true,
    );
  });

  // DST spring-forward — independently verified: America/Los_Angeles
  // springs forward (2am PST -> 3am PDT) on 2026-03-08, making that
  // calendar day only 23 hours long (2026-03-08T08:00:00.000Z through
  // 2026-03-09T06:59:59.999Z). A fixed-24-hour-duration implementation
  // would miscompute this boundary by an hour; this proves the real
  // implementation does not.
  it("DST spring-forward (America/Los_Angeles): the short 23-hour day is still a complete, valid calendar day", () => {
    const springForwardDay = new Date("2026-03-08T00:00:00.000Z");
    expect(
      isQuoteExpired({
        status: "SENT",
        validUntil: springForwardDay,
        organizationTimezone: "America/Los_Angeles",
        now: new Date("2026-03-09T06:59:59.999Z"),
      }),
    ).toBe(false);
    expect(
      isQuoteExpired({
        status: "SENT",
        validUntil: springForwardDay,
        organizationTimezone: "America/Los_Angeles",
        now: new Date("2026-03-09T07:00:00.000Z"),
      }),
    ).toBe(true);
  });

  // DST fall-back — independently verified: America/Los_Angeles falls
  // back (2am PDT -> 1am PST) on 2026-11-01, making that calendar day 25
  // hours long (2026-11-01T07:00:00.000Z through 2026-11-02T07:59:59.999Z).
  it("DST fall-back (America/Los_Angeles): the long 25-hour day is still a single calendar day, not two", () => {
    const fallBackDay = new Date("2026-11-01T00:00:00.000Z");
    expect(
      isQuoteExpired({
        status: "SENT",
        validUntil: fallBackDay,
        organizationTimezone: "America/Los_Angeles",
        now: new Date("2026-11-02T07:59:59.999Z"),
      }),
    ).toBe(false);
    expect(
      isQuoteExpired({
        status: "SENT",
        validUntil: fallBackDay,
        organizationTimezone: "America/Los_Angeles",
        now: new Date("2026-11-02T08:00:00.000Z"),
      }),
    ).toBe(true);
  });

  it("a missing organizationTimezone falls back to UTC", () => {
    expect(isQuoteExpired({ status: "SENT", validUntil, now: new Date("2026-01-15T23:59:59.999Z") })).toBe(false);
    expect(isQuoteExpired({ status: "SENT", validUntil, now: new Date("2026-01-16T00:00:00.000Z") })).toBe(true);
  });

  it("a null organizationTimezone falls back to UTC", () => {
    expect(isQuoteExpired({ status: "SENT", validUntil, organizationTimezone: null, now: new Date("2026-01-15T23:59:59.999Z") })).toBe(false);
    expect(isQuoteExpired({ status: "SENT", validUntil, organizationTimezone: null, now: new Date("2026-01-16T00:00:00.000Z") })).toBe(true);
  });

  it("an empty-string organizationTimezone falls back to UTC", () => {
    expect(isQuoteExpired({ status: "SENT", validUntil, organizationTimezone: "", now: new Date("2026-01-15T23:59:59.999Z") })).toBe(false);
    expect(isQuoteExpired({ status: "SENT", validUntil, organizationTimezone: "", now: new Date("2026-01-16T00:00:00.000Z") })).toBe(true);
  });

  it("an invalid/unrecognized organizationTimezone falls back to UTC", () => {
    expect(
      isQuoteExpired({ status: "SENT", validUntil, organizationTimezone: "Not/AZone", now: new Date("2026-01-15T23:59:59.999Z") }),
    ).toBe(false);
    expect(
      isQuoteExpired({ status: "SENT", validUntil, organizationTimezone: "Not/AZone", now: new Date("2026-01-16T00:00:00.000Z") }),
    ).toBe(true);
  });
});

describe("organizationCalendarDate", () => {
  it("returns the organization-local calendar date, UTC-midnight-represented", () => {
    expect(organizationCalendarDate(new Date("2026-01-15T17:00:00.000Z"), "Asia/Bangkok")).toEqual(
      new Date("2026-01-16T00:00:00.000Z"),
    );
    expect(organizationCalendarDate(new Date("2026-01-16T07:59:59.999Z"), "America/Los_Angeles")).toEqual(
      new Date("2026-01-15T00:00:00.000Z"),
    );
  });

  it("falls back to UTC for a missing, null, empty, or unrecognized timezone", () => {
    const expected = new Date("2026-01-15T00:00:00.000Z");
    const now = new Date("2026-01-15T12:00:00.000Z");
    expect(organizationCalendarDate(now)).toEqual(expected);
    expect(organizationCalendarDate(now, null)).toEqual(expected);
    expect(organizationCalendarDate(now, "")).toEqual(expected);
    expect(organizationCalendarDate(now, "Not/AZone")).toEqual(expected);
  });

  /**
   * F1.2C pre-push hardening §4 — independently confirmed (disposable
   * `node -e`/`Intl` probes, not this production code) that "UTC" itself
   * and legacy aliases such as "US/Pacific" are each accepted by
   * `Intl.DateTimeFormat` and resolve to a real, correct zone, despite
   * being absent from `Intl.supportedValuesOf("timeZone")` on this exact
   * runtime — so a stored value of either must NOT silently fall back to
   * a (here, coincidentally identical) UTC default; it must actually use
   * the real zone.
   */
  it("correctly uses a valid legacy alias (e.g. US/Pacific) rather than silently falling back to UTC merely because it is absent from supportedValuesOf", () => {
    // US/Pacific resolves to America/Los_Angeles — independently
    // confirmed the same boundary instants as the America/Los_Angeles
    // isQuoteExpired test above: still 2026-01-15 at 07:59:59.999Z the
    // next UTC day, already 2026-01-16 at 08:00:00.000Z.
    expect(organizationCalendarDate(new Date("2026-01-16T07:59:59.999Z"), "US/Pacific")).toEqual(
      new Date("2026-01-15T00:00:00.000Z"),
    );
    expect(organizationCalendarDate(new Date("2026-01-16T08:00:00.000Z"), "US/Pacific")).toEqual(
      new Date("2026-01-16T00:00:00.000Z"),
    );
  });

  it("correctly uses the literal string \"UTC\" (not merely coincidentally matching the fallback) despite its own absence from supportedValuesOf", () => {
    expect(organizationCalendarDate(new Date("2026-01-15T23:59:59.999Z"), "UTC")).toEqual(new Date("2026-01-15T00:00:00.000Z"));
    expect(organizationCalendarDate(new Date("2026-01-16T00:00:00.000Z"), "UTC")).toEqual(new Date("2026-01-16T00:00:00.000Z"));
  });
});

describe("isUsableTimezone", () => {
  it("accepts canonical IANA identifiers", () => {
    expect(isUsableTimezone("UTC")).toBe(true);
    expect(isUsableTimezone("Asia/Bangkok")).toBe(true);
    expect(isUsableTimezone("America/Los_Angeles")).toBe(true);
  });

  it("accepts legacy/backward-compatible aliases Intl.DateTimeFormat still resolves, even though they are absent from Intl.supportedValuesOf(\"timeZone\") on this runtime", () => {
    expect(Intl.supportedValuesOf("timeZone").includes("US/Pacific")).toBe(false);
    expect(isUsableTimezone("US/Pacific")).toBe(true);
    expect(Intl.supportedValuesOf("timeZone").includes("UTC")).toBe(false);
    expect(isUsableTimezone("UTC")).toBe(true);
  });

  it("rejects a genuinely invalid/unrecognized value", () => {
    expect(isUsableTimezone("Not/AZone")).toBe(false);
    expect(isUsableTimezone("")).toBe(false);
  });
});

describe("isValidUntilPast", () => {
  it("is false for a null validUntil, regardless of organizationToday", () => {
    expect(isValidUntilPast(null, new Date("2099-01-01T00:00:00.000Z"))).toBe(false);
  });

  it("is true exactly when validUntil's own instant is strictly before organizationToday's", () => {
    const validUntil = new Date("2026-01-15T00:00:00.000Z");
    expect(isValidUntilPast(validUntil, new Date("2026-01-15T00:00:00.000Z"))).toBe(false);
    expect(isValidUntilPast(validUntil, new Date("2026-01-16T00:00:00.000Z"))).toBe(true);
  });
});

describe("isQuoteConverted", () => {
  it("6. a non-null convertedInvoiceId means converted", () => {
    expect(isQuoteConverted({ convertedInvoiceId: "11111111-1111-1111-1111-111111111111" })).toBe(true);
  });

  it("7. a null convertedInvoiceId means not converted", () => {
    expect(isQuoteConverted({ convertedInvoiceId: null })).toBe(false);
  });

  it("an undefined convertedInvoiceId also means not converted", () => {
    expect(isQuoteConverted({ convertedInvoiceId: undefined })).toBe(false);
  });
});

describe("isQuoteEditable", () => {
  it("8. an APPROVED Quote is not editable", () => {
    expect(isQuoteEditable("APPROVED")).toBe(false);
  });

  it("9. a DRAFT Quote is editable", () => {
    expect(isQuoteEditable("DRAFT")).toBe(true);
  });

  it("a SENT Quote is editable", () => {
    expect(isQuoteEditable("SENT")).toBe(true);
  });

  it("a DECLINED Quote is editable", () => {
    expect(isQuoteEditable("DECLINED")).toBe(true);
  });

  it("a converted Quote is never editable, even if its stored status is DRAFT/SENT/DECLINED", () => {
    expect(isQuoteEditable("SENT", "11111111-1111-1111-1111-111111111111")).toBe(false);
  });

  it("a non-converted Quote's editability is governed by status alone", () => {
    expect(isQuoteEditable("DRAFT", null)).toBe(true);
    expect(isQuoteEditable("APPROVED", null)).toBe(false);
  });
});

describe("isQuoteApprovable", () => {
  const now = new Date("2026-06-15T12:00:00Z");
  const future = new Date("2026-07-01T00:00:00Z");
  const past = new Date("2026-01-01T00:00:00Z");

  it("a SENT, not-yet-expired Quote is approvable", () => {
    expect(isQuoteApprovable({ status: "SENT", validUntil: future, now })).toBe(true);
    expect(isQuoteApprovable({ status: "SENT", validUntil: null, now })).toBe(true);
  });

  it("a SENT but expired Quote is not approvable", () => {
    expect(isQuoteApprovable({ status: "SENT", validUntil: past, now })).toBe(false);
  });

  it("a DRAFT/APPROVED/DECLINED Quote is never approvable", () => {
    expect(isQuoteApprovable({ status: "DRAFT", validUntil: null, now })).toBe(false);
    expect(isQuoteApprovable({ status: "APPROVED", validUntil: null, now })).toBe(false);
    expect(isQuoteApprovable({ status: "DECLINED", validUntil: null, now })).toBe(false);
  });

  it("forwards organizationTimezone to isQuoteExpired (F1.2C) — a Quote still within its own validUntil day in Asia/Bangkok is approvable", () => {
    const validUntil = new Date("2026-01-15T00:00:00.000Z");
    expect(
      isQuoteApprovable({
        status: "SENT",
        validUntil,
        organizationTimezone: "Asia/Bangkok",
        now: new Date("2026-01-15T16:59:59.999Z"),
      }),
    ).toBe(true);
    expect(
      isQuoteApprovable({
        status: "SENT",
        validUntil,
        organizationTimezone: "Asia/Bangkok",
        now: new Date("2026-01-15T17:00:00.000Z"),
      }),
    ).toBe(false);
  });
});
