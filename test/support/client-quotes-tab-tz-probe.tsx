/**
 * F1.2A/B — run as a genuinely separate OS process (see
 * client-quotes-tab-timezone-isolation.test.ts, its only caller), never
 * imported directly by any test file, so the requested TZ can be
 * supplied solely via this one process's own `env`. Renders the real,
 * unmodified ClientQuotesTab component — this file contains no
 * date-formatting logic of its own to go stale or drift from it. This
 * is direct evidence that the component itself is wired to the
 * canonical formatter, not only that the formatter is correct in
 * isolation (date-only-tz-probe.ts's own concern).
 *
 * The SENT row's issueDate/validUntil (CLI arguments), the DRAFT row's
 * createdAt (CLI argument) and the DRAFT row's own validUntil (fixed
 * below) are always four distinct instants — a probe that reused one
 * value across them could not detect two fields being swapped, or one
 * field's value being rendered twice in place of its sibling's.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { Prisma } from "../../src/generated/prisma/client";
import { ClientQuotesTab } from "../../src/app/(dashboard)/clients/[id]/quotes-tab";
import type { ClientQuoteRow } from "../../src/app/(dashboard)/clients/[id]/profile-query";

// Three independently distinguishable ISO instants — deliberately never
// the same value twice, so this probe can detect the two specific
// regressions a shared value would hide: issueDate/validUntil swapped
// with each other, or either one rendered twice instead of its sibling
// field (the earlier version of this probe used one shared value for
// both, which could not tell those apart).
const issueDateIso = process.argv[2];
const validUntilIso = process.argv[3];
const draftCreatedAtIso = process.argv[4];
if (!issueDateIso || !validUntilIso || !draftCreatedAtIso) {
  process.stderr.write("Usage: client-quotes-tab-tz-probe.tsx <ISSUE_DATE_ISO> <VALID_UNTIL_ISO> <DRAFT_CREATED_AT_ISO>\n");
  process.exit(1);
}

const sentRow: ClientQuoteRow = {
  id: "11111111-1111-1111-1111-111111111111",
  number: "Q-PROBE-SENT",
  title: null,
  status: "SENT",
  convertedInvoiceId: null,
  total: new Prisma.Decimal("1.00"),
  currency: "USD",
  createdAt: new Date("2020-01-01T00:00:00.000Z"),
  issueDate: new Date(issueDateIso),
  validUntil: new Date(validUntilIso),
  archivedAt: null,
};

// DRAFT's own validUntil — fixed, deliberately distinct from every
// other date value this probe ever renders (createdAt, issueDate, the
// SENT row's validUntil), so a DRAFT row's "Created" value and its own,
// independent "Valid until" field can each be checked on their own,
// never satisfied by the other's value.
const DRAFT_VALID_UNTIL_ISO = "2025-07-04T00:00:00.000Z";

const draftRow: ClientQuoteRow = {
  id: "22222222-2222-2222-2222-222222222222",
  number: "Q-PROBE-DRAFT",
  title: null,
  status: "DRAFT",
  convertedInvoiceId: null,
  total: new Prisma.Decimal("1.00"),
  currency: "USD",
  createdAt: new Date(draftCreatedAtIso),
  issueDate: new Date("2099-01-01T00:00:00.000Z"),
  validUntil: new Date(DRAFT_VALID_UNTIL_ISO),
  archivedAt: null,
};

// A fixed, deterministic reference instant — never this process's own
// ambient wall-clock time — so QuoteStatusBadge's expiration derivation
// is reproducible across every run and every timezone, exactly like
// every other reference-instant fixture already established elsewhere
// in this test suite (e.g. client-quotes-tab-document-date.test.tsx's
// own NOW constant).
const DETERMINISTIC_NOW = new Date("2026-06-15T12:00:00.000Z");

const html = renderToStaticMarkup(
  <ClientQuotesTab clientId="probe-client" quotes={[sentRow, draftRow]} organizationTimezone={null} now={DETERMINISTIC_NOW} />,
);

process.stdout.write(
  JSON.stringify({
    resolvedTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    // Reported so a caller that sets LANG/LC_ALL can confirm the
    // runtime actually adopted that locale, rather than assuming the
    // env var took effect.
    resolvedLocale: Intl.DateTimeFormat().resolvedOptions().locale,
    html,
  }),
);
