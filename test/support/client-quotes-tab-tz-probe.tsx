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
 */
import { renderToStaticMarkup } from "react-dom/server";
import { Prisma } from "../../src/generated/prisma/client";
import { ClientQuotesTab } from "../../src/app/(dashboard)/clients/[id]/quotes-tab";
import type { ClientQuoteRow } from "../../src/app/(dashboard)/clients/[id]/profile-query";

const isoDate = process.argv[2];
const draftIsoDate = process.argv[3];
if (!isoDate || !draftIsoDate) {
  process.stderr.write("Usage: client-quotes-tab-tz-probe.tsx <ISO_DATE> <DRAFT_ISO_DATE>\n");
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
  issueDate: new Date(isoDate),
  validUntil: new Date(isoDate),
  archivedAt: null,
};

const draftRow: ClientQuoteRow = {
  id: "22222222-2222-2222-2222-222222222222",
  number: "Q-PROBE-DRAFT",
  title: null,
  status: "DRAFT",
  convertedInvoiceId: null,
  total: new Prisma.Decimal("1.00"),
  currency: "USD",
  createdAt: new Date(draftIsoDate),
  issueDate: new Date("2099-01-01T00:00:00.000Z"),
  validUntil: null,
  archivedAt: null,
};

const html = renderToStaticMarkup(
  <ClientQuotesTab clientId="probe-client" quotes={[sentRow, draftRow]} organizationTimezone={null} now={new Date()} />,
);

process.stdout.write(
  JSON.stringify({
    resolvedTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    html,
  }),
);
