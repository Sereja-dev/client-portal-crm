import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TimezoneSelect } from "@/components/organization-setup/timezone-select";

const timezones = ["Asia/Tokyo", "Asia/Bangkok", "Asia/Singapore"];

/**
 * Remount-race review finding — real-render coverage of `TimezoneSelect`'s
 * own INITIAL render only (`renderToStaticMarkup` is a one-shot render:
 * no event loop, no `useSyncExternalStore` client-side correction, and
 * `useEffect` never fires — the same limitation and the same technique
 * test/unit/use-table-columns.test.tsx's own header comment documents
 * for its own `useSyncExternalStore`-based hook, for the identical
 * reason: this repo has no jsdom/@testing-library/react harness to
 * drive a real mount-then-correct render sequence). A one-shot render
 * always uses `useSyncExternalStore`'s SERVER snapshot
 * (`hasClientSnapshot = false`) — exactly the render this feature's own
 * safety argument depends on being genuinely non-interactive. What this
 * file proves: that render really is disabled (a real DOM attribute,
 * confirmed in the actual markup, not merely asserted by reading the
 * source), with no suggested value baked in — for every organization
 * that could see a suggestion at all. The real client-side correction
 * (becoming enabled, with or without a detected value) and the one
 * permitted remount are proven in a real browser by
 * test/e2e/searchable-timezone-select.spec.ts; the pure decision logic
 * underlying both renders is exhaustively covered, independent of any
 * render at all, by timezone-detection.test.ts's own
 * `decideTimezoneSuggestion` suite.
 */
describe("TimezoneSelect — initial (server-equivalent) render", () => {
  it("allowDetectionSuggestion=true, no value yet: renders disabled, with no suggested value — the control is genuinely non-interactive before the client-only correction, not merely assumed to resolve first", () => {
    const html = renderToStaticMarkup(
      <TimezoneSelect id="timezone" name="timezone" supportedTimezones={timezones} allowDetectionSuggestion />,
    );
    expect(html).toMatch(/<input[^>]*id="timezone"[^>]*disabled=""/);
    // The hidden FormData-carrying input also shows no value yet — a
    // server/pre-correction submission (which could only ever happen if
    // something bypassed the disabled attribute) would never send a
    // fabricated zone.
    expect(html).toMatch(/<input[^>]*type="hidden"[^>]*name="timezone"[^>]*value=""/);
  });

  it("allowDetectionSuggestion=false (existing persisted value, or a prior submission): renders enabled from the very first render — no pending/disabled frame at all for this path, unaffected by the detection mechanism", () => {
    const html = renderToStaticMarkup(
      <TimezoneSelect
        id="timezone"
        name="timezone"
        defaultValue="Asia/Singapore"
        supportedTimezones={timezones}
        allowDetectionSuggestion={false}
      />,
    );
    expect(html).not.toMatch(/<input[^>]*id="timezone"[^>]*disabled=""/);
    expect(html).toMatch(/<input[^>]*type="hidden"[^>]*name="timezone"[^>]*value="Asia\/Singapore"/);
  });

  it("allowDetectionSuggestion=true but a `value` prop is already present (controlled mode): shouldDetect is false, so this also renders enabled from the first render — detection only ever applies to the genuinely-unset uncontrolled case", () => {
    const html = renderToStaticMarkup(
      <TimezoneSelect
        id="timezone"
        supportedTimezones={timezones}
        allowDetectionSuggestion
        value="Asia/Bangkok"
      />,
    );
    expect(html).not.toMatch(/<input[^>]*id="timezone"[^>]*disabled=""/);
  });
});
