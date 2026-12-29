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
 * Every assertion below is scoped to the ONE table cell (desktop) or
 * the ONE card field (mobile) that is actually supposed to hold a
 * given value — never a whole-row/whole-card occurrence count, which
 * cannot tell two fields being swapped (e.g. issueDate rendered in the
 * Valid until cell and vice versa) apart from both values correctly
 * appearing once each, in the right place.
 */

const PROBE_SCRIPT = path.join(process.cwd(), "test", "support", "client-quotes-tab-tz-probe.tsx");

type ProbeResult = { resolvedTimeZone: string; resolvedLocale: string; html: string };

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
 * for the full rationale. Safe for a nested tag only when that tag
 * never nests inside itself within the scanned fragment (true here for
 * every tag this file scans: <td>/<div>/<span> each appear only as
 * direct siblings within their own immediate parent in this
 * component's actual markup, confirmed by reading quotes-tab.tsx and
 * record-list.tsx directly).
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

/**
 * Desktop column order in quotes-tab.tsx's own <TableHead>: Quote # (0),
 * Status (1), Date (2), Valid until (3), Total (4) — a fixed, directly
 * read-from-source mapping, not inferred.
 */
const DESKTOP_COLUMN = { date: 2, validUntil: 3 } as const;

function desktopCell(rowFragment: string, column: (typeof DESKTOP_COLUMN)[keyof typeof DESKTOP_COLUMN]): string {
  const cells = topLevelFragments(rowFragment, "td");
  const cell = cells[column];
  if (!cell) throw new Error(`No <td> at column ${column} (row has ${cells.length} cells)`);
  return cell;
}

/**
 * Mobile: each RecordCardField renders as its own sibling <div>, whose
 * first <span> is the label and second <span> is the value (see
 * record-list.tsx's own RecordCardField). Resolves the one field whose
 * label matches, then returns ONLY that field's own value span — never
 * the whole card.
 */
function mobileFieldValue(cardFragment: string, labelSubstring: string): string {
  const fieldDivs = topLevelFragments(cardFragment, "div");
  const match = fieldDivs.find((div) => {
    const spans = topLevelFragments(div, "span");
    return spans[0]?.includes(labelSubstring);
  });
  if (!match) throw new Error(`No field with label containing "${labelSubstring}" found among ${fieldDivs.length} fields`);
  const spans = topLevelFragments(match, "span");
  const valueSpan = spans[1];
  if (!valueSpan) throw new Error(`Field "${labelSubstring}" has no value span`);
  return valueSpan;
}

const ISSUE_DATE_ISO = "2026-09-14T00:00:00.000Z";
const ISSUE_DATE_EXPECTED = "9/14/2026";
const VALID_UNTIL_ISO = "2026-10-14T00:00:00.000Z";
const VALID_UNTIL_EXPECTED = "10/14/2026";
const DRAFT_VALID_UNTIL_EXPECTED = "7/4/2025"; // matches the probe's own fixed DRAFT_VALID_UNTIL_ISO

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
    it(`a SENT quote's Date cell holds exactly issueDate (${ISSUE_DATE_ISO} -> "${ISSUE_DATE_EXPECTED}") and its Valid until cell holds exactly validUntil (${VALID_UNTIL_ISO} -> "${VALID_UNTIL_EXPECTED}") — neither swapped, under a real, isolated ${timeZone} process`, () => {
      const result = runProbeInIsolatedProcess(ISSUE_DATE_ISO, VALID_UNTIL_ISO, "2024-01-01T00:00:00.000Z", timeZone);
      expect(result.resolvedTimeZone).toBe(timeZone);

      const rows = rowsByRepresentation(result.html);

      const desktopDateCell = desktopCell(rows.desktop.sent, DESKTOP_COLUMN.date);
      expect(desktopDateCell, "desktop Date cell").toContain("Issue date");
      expect(desktopDateCell, "desktop Date cell").toContain(ISSUE_DATE_EXPECTED);
      expect(desktopDateCell, "desktop Date cell").not.toContain(VALID_UNTIL_EXPECTED);

      const desktopValidUntilCell = desktopCell(rows.desktop.sent, DESKTOP_COLUMN.validUntil);
      expect(desktopValidUntilCell, "desktop Valid until cell").toContain(VALID_UNTIL_EXPECTED);
      expect(desktopValidUntilCell, "desktop Valid until cell").not.toContain(ISSUE_DATE_EXPECTED);

      const mobileDateField = mobileFieldValue(rows.mobile.sent, "Issue date");
      expect(mobileDateField, "mobile Issue date field").toContain(ISSUE_DATE_EXPECTED);
      expect(mobileDateField, "mobile Issue date field").not.toContain(VALID_UNTIL_EXPECTED);

      const mobileValidUntilField = mobileFieldValue(rows.mobile.sent, "Valid until");
      expect(mobileValidUntilField, "mobile Valid until field").toContain(VALID_UNTIL_EXPECTED);
      expect(mobileValidUntilField, "mobile Valid until field").not.toContain(ISSUE_DATE_EXPECTED);
    });

    for (const { iso, expected } of CREATED_AT_FIXTURES) {
      it(`a DRAFT quote's Created field holds exactly createdAt ${iso} -> "${expected}" and its own Valid until field holds its own independent value, under a real, isolated ${timeZone} process`, () => {
        const result = runProbeInIsolatedProcess(ISSUE_DATE_ISO, VALID_UNTIL_ISO, iso, timeZone);
        expect(result.resolvedTimeZone).toBe(timeZone);

        const rows = rowsByRepresentation(result.html);

        const desktopDateCell = desktopCell(rows.desktop.draft, DESKTOP_COLUMN.date);
        expect(desktopDateCell, "desktop Date cell").toContain("Created");
        expect(desktopDateCell, "desktop Date cell").toContain(expected);
        expect(desktopDateCell, "desktop Date cell").not.toContain("Issue date");
        expect(desktopDateCell, "desktop Date cell").not.toContain(DRAFT_VALID_UNTIL_EXPECTED);

        const desktopValidUntilCell = desktopCell(rows.desktop.draft, DESKTOP_COLUMN.validUntil);
        expect(desktopValidUntilCell, "desktop Valid until cell").toContain(DRAFT_VALID_UNTIL_EXPECTED);
        expect(desktopValidUntilCell, "desktop Valid until cell").not.toContain(expected);

        const mobileDateField = mobileFieldValue(rows.mobile.draft, "Created");
        expect(mobileDateField, "mobile Created field").toContain(expected);
        expect(mobileDateField, "mobile Created field").not.toContain(DRAFT_VALID_UNTIL_EXPECTED);

        const mobileValidUntilField = mobileFieldValue(rows.mobile.draft, "Valid until");
        expect(mobileValidUntilField, "mobile Valid until field").toContain(DRAFT_VALID_UNTIL_EXPECTED);
        expect(mobileValidUntilField, "mobile Valid until field").not.toContain(expected);
      });
    }
  }

  it("an ambient non-en-US OS locale (de-DE) cannot change the intended en-US display convention — field-scoped, under UTC — with the child process's own resolved locale explicitly confirmed", () => {
    const result = runProbeInIsolatedProcess(ISSUE_DATE_ISO, VALID_UNTIL_ISO, "2024-01-01T00:00:00.000Z", "UTC", {
      LANG: "de_DE.UTF-8",
      LC_ALL: "de_DE.UTF-8",
    });
    expect(result.resolvedTimeZone).toBe("UTC");
    // Setting LANG/LC_ALL alone does not prove the child process's own
    // Intl machinery actually adopted that locale — confirm directly.
    expect(result.resolvedLocale).toBe("de-DE");

    const rows = rowsByRepresentation(result.html);

    // de-DE's own convention is DD.MM.YYYY — if the ambient locale ever
    // leaked through an un-pinned formatter call, these field-scoped
    // checks would fail here instead of silently matching whatever the
    // CI runner's own locale happens to be.
    const desktopDateCell = desktopCell(rows.desktop.sent, DESKTOP_COLUMN.date);
    expect(desktopDateCell).toContain(ISSUE_DATE_EXPECTED);
    expect(desktopDateCell).not.toMatch(/14\.09\.2026/);

    const desktopValidUntilCell = desktopCell(rows.desktop.sent, DESKTOP_COLUMN.validUntil);
    expect(desktopValidUntilCell).toContain(VALID_UNTIL_EXPECTED);
    expect(desktopValidUntilCell).not.toMatch(/14\.10\.2026/);

    const mobileDateField = mobileFieldValue(rows.mobile.sent, "Issue date");
    expect(mobileDateField).toContain(ISSUE_DATE_EXPECTED);
    expect(mobileDateField).not.toMatch(/14\.09\.2026/);

    const mobileValidUntilField = mobileFieldValue(rows.mobile.sent, "Valid until");
    expect(mobileValidUntilField).toContain(VALID_UNTIL_EXPECTED);
    expect(mobileValidUntilField).not.toMatch(/14\.10\.2026/);
  });
});
