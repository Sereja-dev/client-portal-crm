import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * F1.2A/B — date-only-timezone-isolation.test.ts already proves the
 * shared formatDateOnlyForDisplay helper itself is timezone-safe in
 * isolation. This file closes the remaining gap: direct evidence that
 * ClientQuotesTab is actually wired to that formatter, by rendering the
 * real, unmodified component in a genuinely separate OS process per
 * timezone (supplied only via that one child process's own `env`,
 * never this process's `process.env.TZ`). Every expected calendar date
 * below is a plain literal, independently chosen — never computed via
 * an ambient-timezone-dependent expression.
 */

const PROBE_SCRIPT = path.join(process.cwd(), "test", "support", "client-quotes-tab-tz-probe.tsx");

type ProbeResult = { resolvedTimeZone: string; html: string };

function runProbeInIsolatedProcess(iso: string, draftIso: string, timeZone: string): ProbeResult {
  const output = execFileSync("npx", ["tsx", PROBE_SCRIPT, iso, draftIso], {
    encoding: "utf8",
    env: { ...process.env, TZ: timeZone },
  });
  return JSON.parse(output) as ProbeResult;
}

const ISSUE_DATE_FIXTURES = [
  { iso: "2026-09-14T00:00:00.000Z", expected: "9/14/2026" },
  { iso: "2026-10-14T00:00:00.000Z", expected: "10/14/2026" },
] as const;

// Pre-hydration (server-rendered) createdAt must always render as the
// UTC calendar day, regardless of the server process's own ambient
// timezone — exactly the fixtures the task's own hydration-boundary
// requirement names.
const CREATED_AT_FIXTURES = [
  { iso: "2026-01-06T00:30:00.000Z", expected: "1/6/2026" },
  { iso: "2026-01-06T23:30:00.000Z", expected: "1/6/2026" },
] as const;

const TIMEZONES = ["UTC", "America/Los_Angeles", "Asia/Bangkok", "Asia/Tokyo"] as const;

describe("ClientQuotesTab — preserves the intended calendar day across real, isolated server-process timezones", () => {
  for (const timeZone of TIMEZONES) {
    for (const { iso, expected } of ISSUE_DATE_FIXTURES) {
      it(`a SENT quote's issueDate/validUntil ${iso} renders "${expected}" under a real, isolated ${timeZone} process`, () => {
        const result = runProbeInIsolatedProcess(iso, "2026-01-01T00:00:00.000Z", timeZone);
        expect(result.resolvedTimeZone).toBe(timeZone);
        // issueDate and validUntil are rendered independently but share
        // the same input value in this probe — both must show the
        // correct calendar day, twice each (desktop + mobile).
        expect(result.html.match(new RegExp(expected.replace("/", "\\/"), "g"))?.length).toBe(4);
      });
    }

    for (const { iso, expected } of CREATED_AT_FIXTURES) {
      it(`a DRAFT quote's pre-hydration createdAt ${iso} renders "${expected}" under a real, isolated ${timeZone} process`, () => {
        const result = runProbeInIsolatedProcess("2026-01-01T00:00:00.000Z", iso, timeZone);
        expect(result.resolvedTimeZone).toBe(timeZone);
        expect(result.html).toContain(expected);
      });
    }
  }
});
