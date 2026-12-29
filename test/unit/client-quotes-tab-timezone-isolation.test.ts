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
 *
 * issueDate, validUntil and the DRAFT row's createdAt are always three
 * distinct fixture instants, each with its own distinct expected
 * calendar date — assertions below are scoped to the actual rendered
 * row/card for that field, not whole-HTML occurrence counts, so a
 * regression that swapped two fields or rendered one twice would be
 * caught directly rather than coincidentally passing a count check.
 */

const PROBE_SCRIPT = path.join(process.cwd(), "test", "support", "client-quotes-tab-tz-probe.tsx");

type ProbeResult = { resolvedTimeZone: string; html: string };

function runProbeInIsolatedProcess(
  issueDateIso: string,
  validUntilIso: string,
  draftCreatedAtIso: string,
  timeZone: string,
  extraEnv: Record<string, string> = {},
): ProbeResult {
  const output = execFileSync("npx", ["tsx", PROBE_SCRIPT, issueDateIso, validUntilIso, draftCreatedAtIso], {
    encoding: "utf8",
    env: { ...process.env, TZ: timeZone, ...extraEnv },
  });
  return JSON.parse(output) as ProbeResult;
}

/**
 * Splits static-markup HTML into each top-level <tagName>'s own outer
 * HTML fragment, bounded by that element's own matching close tag —
 * see client-quotes-tab-document-date.test.tsx's own identical helper
 * for the full rationale.
 */
function topLevelFragments(html: string, tagName: string): string[] {
  const marker = `<${tagName}`;
  const closeTag = `</${tagName}>`;
  const fragments: string[] = [];
  let idx = html.indexOf(marker);
  while (idx !== -1) {
    const nextChar = html[idx + marker.length];
    if (nextChar === " " || nextChar === ">") {
      const closeIdx = html.indexOf(closeTag, idx);
      if (closeIdx !== -1) fragments.push(html.slice(idx, closeIdx + closeTag.length));
    }
    idx = html.indexOf(marker, idx + marker.length);
  }
  return fragments;
}

/**
 * Resolves this probe's two rows (SENT, DRAFT) independently on both
 * representations (desktop <tr>, mobile <li>) by matching each row's
 * own, never-shared number — never a single whole-document check.
 */
function rowsByRepresentation(html: string): { desktop: { sent: string; draft: string }; mobile: { sent: string; draft: string } } {
  const trFragments = topLevelFragments(html, "tr").slice(1); // row 0 is the header
  const liFragments = topLevelFragments(html, "li");
  const findRow = (fragments: string[], needle: string): string => {
    const match = fragments.find((f) => f.includes(needle));
    if (!match) throw new Error(`No fragment containing "${needle}" found among ${fragments.length} fragments`);
    return match;
  };
  return {
    desktop: { sent: findRow(trFragments, "Q-PROBE-SENT"), draft: findRow(trFragments, "Q-PROBE-DRAFT") },
    mobile: { sent: findRow(liFragments, "Q-PROBE-SENT"), draft: findRow(liFragments, "Q-PROBE-DRAFT") },
  };
}

const ISSUE_DATE_ISO = "2026-09-14T00:00:00.000Z";
const ISSUE_DATE_EXPECTED = "9/14/2026";
const VALID_UNTIL_ISO = "2026-10-14T00:00:00.000Z";
const VALID_UNTIL_EXPECTED = "10/14/2026";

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
    it(`a SENT quote's issueDate (${ISSUE_DATE_ISO} -> "${ISSUE_DATE_EXPECTED}") and validUntil (${VALID_UNTIL_ISO} -> "${VALID_UNTIL_EXPECTED}") each render their own correct, distinct date, under a real, isolated ${timeZone} process`, () => {
      const result = runProbeInIsolatedProcess(ISSUE_DATE_ISO, VALID_UNTIL_ISO, "2024-01-01T00:00:00.000Z", timeZone);
      expect(result.resolvedTimeZone).toBe(timeZone);

      const rows = rowsByRepresentation(result.html);
      for (const [label, sentRow] of [
        ["desktop", rows.desktop.sent],
        ["mobile", rows.mobile.sent],
      ] as const) {
        expect(sentRow, `${label} SENT row`).toContain(ISSUE_DATE_EXPECTED);
        expect(sentRow, `${label} SENT row`).toContain(VALID_UNTIL_EXPECTED);
        // Neither field's value substitutes for the other's — ruling out
        // a regression that renders the same (wrong) field twice.
        expect(sentRow.match(new RegExp(ISSUE_DATE_EXPECTED.replace("/", "\\/"), "g")), `${label} SENT row issueDate count`).toHaveLength(1);
        expect(sentRow.match(new RegExp(VALID_UNTIL_EXPECTED.replace("/", "\\/"), "g")), `${label} SENT row validUntil count`).toHaveLength(1);
      }
    });

    for (const { iso, expected } of CREATED_AT_FIXTURES) {
      it(`a DRAFT quote's pre-hydration createdAt ${iso} renders "${expected}" in its own Created field, under a real, isolated ${timeZone} process`, () => {
        const result = runProbeInIsolatedProcess(ISSUE_DATE_ISO, VALID_UNTIL_ISO, iso, timeZone);
        expect(result.resolvedTimeZone).toBe(timeZone);

        const rows = rowsByRepresentation(result.html);
        for (const [label, draftRow] of [
          ["desktop", rows.desktop.draft],
          ["mobile", rows.mobile.draft],
        ] as const) {
          expect(draftRow, `${label} DRAFT row`).toContain("Created");
          expect(draftRow, `${label} DRAFT row`).toContain(expected);
          expect(draftRow, `${label} DRAFT row`).not.toContain("Issue date");
        }
      });
    }
  }

  it("an ambient non-en-US OS locale (de-DE) cannot change the intended en-US display convention — scoped to the actual SENT/DRAFT rows, under UTC", () => {
    const result = runProbeInIsolatedProcess(ISSUE_DATE_ISO, VALID_UNTIL_ISO, "2024-01-01T00:00:00.000Z", "UTC", {
      LANG: "de_DE.UTF-8",
      LC_ALL: "de_DE.UTF-8",
    });
    expect(result.resolvedTimeZone).toBe("UTC");

    const rows = rowsByRepresentation(result.html);
    for (const [label, sentRow] of [
      ["desktop", rows.desktop.sent],
      ["mobile", rows.mobile.sent],
    ] as const) {
      // de-DE's own convention is DD.MM.YYYY — if the ambient locale ever
      // leaked through an un-pinned formatter call, this would fail here
      // instead of silently matching whatever the CI runner's own
      // locale happens to be.
      expect(sentRow, `${label} SENT row`).toContain(ISSUE_DATE_EXPECTED);
      expect(sentRow, `${label} SENT row`).toContain(VALID_UNTIL_EXPECTED);
      expect(sentRow, `${label} SENT row`).not.toMatch(/14\.09\.2026|14\.10\.2026/);
    }
  });
});
