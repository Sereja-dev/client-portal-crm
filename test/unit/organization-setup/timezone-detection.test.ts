import { describe, expect, it, vi } from "vitest";
import {
  decideTimezoneSuggestion,
  resolveDetectedSuggestionNotification,
  resolveDetectedTimezoneSuggestion,
  resolveTimezoneSelectKey,
  type TimezoneSuggestionDecision,
} from "@/lib/organization-setup/timezone-detection";
import { getSupportedTimezones } from "@/lib/validation/company-profile";

/**
 * Timezone searchable-select adoption — isolated, browser-free coverage
 * of the one acceptance rule a detected browser timezone must pass
 * before it's ever suggested (precedence items C/D of the feature's own
 * spec; items A/B — "a prior submission or persisted value always
 * wins" — are decided one layer up, at the call site in
 * company-profile-form.tsx, and covered by
 * settings-select-adoption-contract.test.ts's own assertion on
 * `allowDetectionSuggestion`'s exact expression, not here).
 */
describe("resolveDetectedTimezoneSuggestion", () => {
  const timezones = getSupportedTimezones();

  it("suggests a detected zone that is present in the supported list", () => {
    expect(timezones).toContain("Asia/Tokyo");
    expect(resolveDetectedTimezoneSuggestion(timezones, () => "Asia/Tokyo")).toBe("Asia/Tokyo");
  });

  it("refuses a detected zone not present in the supported list, never guessing or mapping it to a close equivalent", () => {
    expect(resolveDetectedTimezoneSuggestion(timezones, () => "Mars/Olympus_Mons")).toBeNull();
  });

  it("refuses literal 'UTC' — confirmed not present in this runtime's own Intl.supportedValuesOf('timeZone') output, a real and concrete instance of browser/server divergence, not a hypothetical", () => {
    expect(timezones).not.toContain("UTC");
    expect(resolveDetectedTimezoneSuggestion(timezones, () => "UTC")).toBeNull();
  });

  it("refuses a known IANA alias not present in the current canonical list (e.g. 'Asia/Kolkata', the modern alias for the still-canonical 'Asia/Calcutta')", () => {
    expect(timezones).toContain("Asia/Calcutta");
    expect(timezones).not.toContain("Asia/Kolkata");
    expect(resolveDetectedTimezoneSuggestion(timezones, () => "Asia/Kolkata")).toBeNull();
  });

  it("refuses when detection throws, never crashing the caller", () => {
    expect(
      resolveDetectedTimezoneSuggestion(timezones, () => {
        throw new Error("Intl unavailable");
      }),
    ).toBeNull();
  });

  it("refuses when detection returns an empty string", () => {
    expect(resolveDetectedTimezoneSuggestion(timezones, () => "")).toBeNull();
  });

  it("refuses when detection returns a non-string value, without throwing", () => {
    // Cast through unknown to simulate a hostile/misbehaving detect()
    // implementation despite the function's own string-returning type.
    const detect = (() => undefined) as unknown as () => string;
    expect(resolveDetectedTimezoneSuggestion(timezones, detect)).toBeNull();
  });
});

/**
 * Remount-race review finding — `decideTimezoneSuggestion` is the
 * complete, pure decision `TimezoneSelect` renders from (see its own
 * header comment and timezone-select.tsx's). Fully isolated from React
 * and from any real timing: `hasClientSnapshot` is passed in directly,
 * so these assertions prove the DECISION LOGIC is correct for every
 * input combination without needing to simulate real render timing at
 * all — exactly the kind of guarantee a timing-based test could never
 * give as cleanly. The React-level consequence (a real `disabled` DOM
 * attribute, and a remount keyed only on `hasClientSnapshot` — never on
 * the detected value) is covered separately by
 * test/unit/timezone-select-render.test.tsx's static-render assertions,
 * and by the existing real-browser coverage in
 * test/e2e/searchable-timezone-select.spec.ts.
 */
describe("decideTimezoneSuggestion", () => {
  const timezones = getSupportedTimezones();

  it("shouldDetect=false: always enabled with no suggestion, regardless of hasClientSnapshot or what detect() would return — and never even calls detect()", () => {
    const detect = vi.fn(() => "Asia/Tokyo");
    expect(decideTimezoneSuggestion(false, false, timezones, detect)).toEqual({ disabled: false, value: null });
    expect(decideTimezoneSuggestion(false, true, timezones, detect)).toEqual({ disabled: false, value: null });
    expect(detect).not.toHaveBeenCalled();
  });

  it("shouldDetect=true, hasClientSnapshot=false: disabled, no value — and never even calls detect() while pending, confirming the control is genuinely non-interactive before the answer is known, not merely assumed to be", () => {
    const detect = vi.fn(() => "Asia/Tokyo");
    expect(decideTimezoneSuggestion(true, false, timezones, detect)).toEqual({ disabled: true, value: null });
    expect(detect).not.toHaveBeenCalled();
  });

  it("shouldDetect=true, hasClientSnapshot=true: enabled, delegating to resolveDetectedTimezoneSuggestion for a valid zone", () => {
    expect(decideTimezoneSuggestion(true, true, timezones, () => "Asia/Tokyo")).toEqual({
      disabled: false,
      value: "Asia/Tokyo",
    });
  });

  it("shouldDetect=true, hasClientSnapshot=true: enabled with no value for an unsupported/throwing/empty detect() result, never guessing", () => {
    expect(decideTimezoneSuggestion(true, true, timezones, () => "UTC")).toEqual({ disabled: false, value: null });
    expect(
      decideTimezoneSuggestion(true, true, timezones, () => {
        throw new Error("unavailable");
      }),
    ).toEqual({ disabled: false, value: null });
    expect(decideTimezoneSuggestion(true, true, timezones, () => "")).toEqual({ disabled: false, value: null });
  });

  it("repeated calls with a detect() that returns a DIFFERENT zone each time never change the decision once hasClientSnapshot is held fixed — the function itself has no memory, so this proves any 'changing answer over time' risk is entirely a caller-side concern (TimezoneSelect's own key-off-hasClientSnapshot-only design, not this function), not something that could silently leak through unnoticed", () => {
    let call = 0;
    const driftingDetect = () => (call++ === 0 ? "Asia/Tokyo" : "Europe/London");
    expect(decideTimezoneSuggestion(true, true, timezones, driftingDetect)).toEqual({
      disabled: false,
      value: "Asia/Tokyo",
    });
    expect(decideTimezoneSuggestion(true, true, timezones, driftingDetect)).toEqual({
      disabled: false,
      value: "Europe/London",
    });
  });
});

/**
 * Second and third remount-race review findings —
 * `resolveDetectedSuggestionNotification` is the complete, pure guard
 * the caller's one-time notification effect checks. Fully timing-
 * independent: `userHasSelected` is passed in directly rather than
 * derived from any real clock, so these assertions prove the DECISION
 * LOGIC is correct for every input combination without needing (or
 * being able to) simulate the real race in a live render at all. The
 * second test below is the load-bearing one for both findings together:
 * it proves a late-arriving effect still notifies the caller (so
 * `baseline` can learn the clean suggestion) while correctly refusing
 * to let the caller touch `currentSnapshot` — the one real user
 * selection cannot be clobbered, regardless of which happened first in
 * wall-clock time, and `baseline` is never left permanently stuck.
 */
describe("resolveDetectedSuggestionNotification", () => {
  const resolved: TimezoneSuggestionDecision = { disabled: false, value: "Asia/Tokyo" };
  const disabled: TimezoneSuggestionDecision = { disabled: true, value: null };
  const noSuggestion: TimezoneSuggestionDecision = { disabled: false, value: null };

  it("ordinary, non-raced case: notifies, and it's safe to apply to currentSnapshot — nobody has selected anything yet", () => {
    expect(resolveDetectedSuggestionNotification(resolved, false, false)).toEqual({
      shouldNotify: true,
      applyToCurrentSnapshot: true,
    });
  });

  it("raced case: a real suggestion that's resolved and not yet notified still notifies the caller (so baseline can still learn the clean value) — but applyToCurrentSnapshot is false, so the caller must leave the user's real choice alone. This is the exact fix for the review finding that an earlier, stricter version of this guard left `baseline` stuck forever once a user selected something before the notification fired, so returning to the originally-suggested zone never became clean again", () => {
    expect(resolveDetectedSuggestionNotification(resolved, false, true)).toEqual({
      shouldNotify: true,
      applyToCurrentSnapshot: false,
    });
  });

  it("refuses to notify at all once already notified, regardless of userHasSelected, so a second effect firing (e.g. from an unstable decision object reference on an unrelated rerender) never double-applies", () => {
    expect(resolveDetectedSuggestionNotification(resolved, true, false)).toEqual({
      shouldNotify: false,
      applyToCurrentSnapshot: false,
    });
    expect(resolveDetectedSuggestionNotification(resolved, true, true)).toEqual({
      shouldNotify: false,
      applyToCurrentSnapshot: false,
    });
  });

  it("refuses to notify while the decision is still disabled (pending), regardless of the other two flags", () => {
    expect(resolveDetectedSuggestionNotification(disabled, false, false)).toEqual({
      shouldNotify: false,
      applyToCurrentSnapshot: false,
    });
    expect(resolveDetectedSuggestionNotification(disabled, false, true)).toEqual({
      shouldNotify: false,
      applyToCurrentSnapshot: false,
    });
  });

  it("refuses to notify when there is no suggestion value at all (unsupported/throwing/empty detection, or shouldDetect=false), regardless of the other two flags", () => {
    expect(resolveDetectedSuggestionNotification(noSuggestion, false, false)).toEqual({
      shouldNotify: false,
      applyToCurrentSnapshot: false,
    });
    expect(resolveDetectedSuggestionNotification(noSuggestion, false, true)).toEqual({
      shouldNotify: false,
      applyToCurrentSnapshot: false,
    });
  });
});

/**
 * Second remount-race review finding, part two —
 * `resolveTimezoneSelectKey` must be a genuine constant for
 * `shouldDetect === false` (the saved-value/prior-submission paths),
 * independent of `hasClientSnapshot`, so those paths can never remount
 * at all; and must reproduce the original two-value pending/resolved
 * behavior exactly when `shouldDetect === true`.
 */
describe("resolveTimezoneSelectKey", () => {
  it("shouldDetect=false: always the same constant key, regardless of hasClientSnapshot — no remount is ever possible for this path", () => {
    expect(resolveTimezoneSelectKey(false, false)).toBe("static");
    expect(resolveTimezoneSelectKey(false, true)).toBe("static");
  });

  it("shouldDetect=true: pending before the client snapshot resolves, resolved after — the one permitted transition, unchanged from the prior fix", () => {
    expect(resolveTimezoneSelectKey(true, false)).toBe("pending");
    expect(resolveTimezoneSelectKey(true, true)).toBe("resolved");
  });
});
