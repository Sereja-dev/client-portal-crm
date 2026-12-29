import Link from "next/link";
import { EmptyState } from "@/components/ui/empty-state";
import { QuoteStatusBadge } from "@/components/quotes/quote-status-badge";
import { getQuoteDocumentDateField } from "@/lib/quotes/document-date";
import { QuoteCreatedDate } from "@/components/quotes/quote-created-date";
import { formatDateOnlyForDisplay } from "@/lib/invoices/date-only";
import { formatCurrency } from "@/lib/format";
import { ACTION_LINK_CLASSES } from "@/components/ui/action-link-classes";
import {
  Table,
  TableHead,
  TableHeaderCell,
  TableBody,
  TableRow,
  TableCell,
} from "@/components/ui/table";
import { RecordCardList, RecordCard, RecordCardField } from "@/components/ui/record-list";
import type { ClientQuoteRow } from "./profile-query";

const PRIMARY_LINK_CLASSES =
  "focus-visible:ring-focus-ring rounded-md bg-accent px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-accent-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2";

/**
 * F1.2A/F1.2B follow-up — issueDate/validUntil are date-only values,
 * always persisted at midnight UTC (see date-only.ts's own parseDateOnly
 * contract). The previous bare, unpinned `date.toLocaleDateString()`
 * rendered in the caller's own ambient timezone and locale: on a
 * negative-UTC-offset server process, midnight UTC rolls back to the
 * previous calendar day, and even without a rollback, an unpinned
 * locale can still produce a different digit order than the rest of
 * this product. Reuses the same canonical, "en-US"-pinned formatter
 * already used by the Client Hub Invoices tab.
 */
function formatDate(date: Date | null): string {
  return date ? formatDateOnlyForDisplay(date, "en-US") : "—";
}

/** Each row's own total is formatted in that quote's own currency — never summed across rows (Section 14's own explicit invariant). */
export function ClientQuotesTab({
  clientId,
  quotes,
  organizationTimezone,
  now,
}: {
  clientId: string;
  quotes: ClientQuoteRow[];
  /** The owning organization's own persisted timezone — see QuoteLifecycleControls' own identical prop doc (F1.2C). */
  organizationTimezone: string | null;
  /** One shared reference instant for every row's own status badge on this render (F1.2C pre-push hardening §3) — never a per-row independent `new Date()`. */
  now: Date;
}) {
  if (quotes.length === 0) {
    return (
      <EmptyState
        title="No quotes yet"
        description="Quotes for this client will appear here."
        action={
          <Link href={`/quotes/new?clientId=${clientId}`} className={PRIMARY_LINK_CLASSES}>
            Create quote
          </Link>
        }
      />
    );
  }

  return (
    <>
      <div className="hidden md:block">
        <Table>
          <TableHead>
            <tr>
              <TableHeaderCell>Quote #</TableHeaderCell>
              <TableHeaderCell>Status</TableHeaderCell>
              <TableHeaderCell>Date</TableHeaderCell>
              <TableHeaderCell>Valid until</TableHeaderCell>
              <TableHeaderCell align="right">Total</TableHeaderCell>
            </tr>
          </TableHead>
          <TableBody>
            {quotes.map((quote) => {
              const documentDate = getQuoteDocumentDateField(quote.status);
              return (
                <TableRow key={quote.id}>
                  <TableCell emphasis>
                    <Link href={`/quotes/${quote.id}/edit`} className={ACTION_LINK_CLASSES}>
                      {quote.number}
                    </Link>
                    {quote.archivedAt !== null && <span className="text-text-muted ml-2 text-xs">Archived</span>}
                  </TableCell>
                  <TableCell>
                    <QuoteStatusBadge quote={{ ...quote, organizationTimezone, now }} />
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-col">
                      <span className="text-text-muted text-xs font-medium">{documentDate.label}</span>
                      <span>
                        {documentDate.field === "createdAt" ? (
                          <QuoteCreatedDate createdAt={quote.createdAt} />
                        ) : (
                          formatDate(quote.issueDate)
                        )}
                      </span>
                    </div>
                  </TableCell>
                  <TableCell>{formatDate(quote.validUntil)}</TableCell>
                  <TableCell align="right">{formatCurrency(Number(quote.total), quote.currency)}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>

      <RecordCardList>
        {quotes.map((quote) => {
          const documentDate = getQuoteDocumentDateField(quote.status);
          return (
            <RecordCard key={quote.id}>
              <RecordCardField
                label="Quote #"
                value={
                  <>
                    <Link href={`/quotes/${quote.id}/edit`} className={ACTION_LINK_CLASSES}>
                      {quote.number}
                    </Link>
                    {quote.archivedAt !== null && <span className="text-text-muted ml-2 text-xs">Archived</span>}
                  </>
                }
                emphasis
              />
              <RecordCardField label="Status" value={<QuoteStatusBadge quote={{ ...quote, organizationTimezone, now }} />} />
              <RecordCardField
                label={documentDate.label}
                value={
                  documentDate.field === "createdAt" ? (
                    <QuoteCreatedDate createdAt={quote.createdAt} />
                  ) : (
                    formatDate(quote.issueDate)
                  )
                }
              />
              <RecordCardField label="Valid until" value={formatDate(quote.validUntil)} />
              <RecordCardField label="Total" value={formatCurrency(Number(quote.total), quote.currency)} />
            </RecordCard>
          );
        })}
      </RecordCardList>
    </>
  );
}
