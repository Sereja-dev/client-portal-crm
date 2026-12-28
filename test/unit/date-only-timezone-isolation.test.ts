import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * F1.1 — the fix for ClientInvoicesTab's own formatDate() (and the
 * matching locale pin on project-invoices-tab.tsx) depends entirely on
 * formatDateOnlyForDisplay's own explicit `timeZone: "UTC"` option
 * never being dropped. The pre-push review identified a real,
 * confirmed gap: the existing component-render unit tests derive their
 * own expected value with an INDEPENDENT expression that is itself
 * still pinned to UTC — so on a CI runner whose own ambient timezone
 * already happens to be UTC (GitHub Actions' documented default, and
 * this repository's workflows set no TZ override), a future regression
 * that dropped formatDateOnlyForDisplay's UTC pin would coincidentally
 * still produce the identical output there and pass completely
 * undetected.
 *
 * This file closes that gap by running the REAL formatter — imported
 * unmodified by date-only-tz-probe.ts, never reimplemented here — in a
 * genuinely separate OS process per timezone, with that timezone
 * supplied only via that one child process's own `env` (never this
 * process's `process.env.TZ`, so nothing is permanently changed and
 * nothing can leak into any other, possibly concurrent, test). Each
 * run reports the timezone its own `Intl` actually resolved inside
 * that process, so a wrong or silently-ignored TZ is caught directly
 * rather than assumed. Every expected calendar date below is a plain
 * literal, independently chosen — never computed via
 * `toLocaleDateString` or any other ambient-timezone-dependent
 * expression — so this suite cannot pass by quietly reproducing
 * whatever mistake it exists to catch.
 */

const PROBE_SCRIPT = path.join(process.cwd(), "test", "support", "date-only-tz-probe.ts");

type ProbeResult = { resolvedTimeZone: string; formatted: string };

function runProbeInIsolatedProcess(iso: string, timeZone: string): ProbeResult {
  const output = execFileSync("npx", ["tsx", PROBE_SCRIPT, iso], {
    encoding: "utf8",
    env: { ...process.env, TZ: timeZone },
  });
  return JSON.parse(output) as ProbeResult;
}

const FIXTURES = [
  { iso: "2026-08-21T00:00:00.000Z", expected: "8/21/2026" },
  { iso: "2026-01-01T00:00:00.000Z", expected: "1/1/2026" },
  { iso: "2024-02-29T00:00:00.000Z", expected: "2/29/2024" }, // leap day
] as const;

const TIMEZONES = ["UTC", "America/Los_Angeles", "Asia/Bangkok"] as const;

describe("formatDateOnlyForDisplay — preserves the intended calendar day across real, isolated server-process timezones", () => {
  for (const timeZone of TIMEZONES) {
    for (const { iso, expected } of FIXTURES) {
      it(`${iso} renders "${expected}" under a real, isolated ${timeZone} process`, () => {
        const result = runProbeInIsolatedProcess(iso, timeZone);
        // The requested timezone must have genuinely taken effect
        // inside the process that ran the real formatter — never
        // merely assumed from the env var having been set.
        expect(result.resolvedTimeZone).toBe(timeZone);
        expect(result.formatted).toBe(expected);
      });
    }
  }
});
