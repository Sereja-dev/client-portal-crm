/**
 * F1.1 — run as a genuinely separate OS process (see
 * date-only-timezone-isolation.test.ts, its only caller), never
 * imported directly by any test file, so the requested TZ can be
 * supplied solely via this one process's own `env` — nothing leaks
 * back into the Vitest process or any other concurrent test.
 *
 * Imports the real, unmodified production formatter — this file
 * contains no date-formatting logic of its own to go stale or drift
 * from it.
 */
import { formatDateOnlyForDisplay } from "../../src/lib/invoices/date-only";

const isoDate = process.argv[2];
if (!isoDate) {
  process.stderr.write("Usage: date-only-tz-probe.ts <ISO_DATE>\n");
  process.exit(1);
}

process.stdout.write(
  JSON.stringify({
    resolvedTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    formatted: formatDateOnlyForDisplay(new Date(isoDate), "en-US"),
  }),
);
