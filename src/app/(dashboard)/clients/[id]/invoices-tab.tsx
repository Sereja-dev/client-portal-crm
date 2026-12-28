import Link from "next/link";
import { EmptyState } from "@/components/ui/empty-state";
import { StatusBadge } from "@/components/ui/status-badge";
import { formatInvoiceStatusLabel } from "@/lib/invoices/status-label";
import { getInvoiceDocumentDateField } from "@/lib/invoices/document-date";
import { InvoiceCreatedDate } from "@/components/invoices/invoice-created-date";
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
import type { ClientInvoiceRow } from "./profile-query";

const PRIMARY_LINK_CLASSES =
  "focus-visible:ring-focus-ring rounded-md bg-accent px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-accent-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2";

/**
 * F1.1 follow-up — issueDate/dueDate are date-only values, always
 * persisted at midnight UTC (see date-only.ts's own parseDateOnly
 * contract). This previously called the bare, unpinned
 * `date.toLocaleDateString()`, which renders in the CALLER's own
 * ambient timezone: on any negative-UTC-offset server process (e.g.
 * America/Los_Angeles), midnight UTC rolls back to the PREVIOUS
 * calendar day — confirmed directly: `TZ=America/Los_Angeles node -e
 * "new Date('2026-08-21T00:00:00.000Z').toLocaleDateString()"` printed
 * "20.08.2026", one day short of the real August 21 document date.
 * Reuses the established UTC-safe date-only formatter (already used by
 * the Project Hub's own Invoices tab) with the same explicit "en-US"
 * locale pin as InvoiceCreatedDate's own formatting, so Created/Issue
 * date/Due never mix digit-order within the same list regardless of
 * the server process's own ambient locale.
 */
function formatDate(date: Date | null): string {
  return date ? formatDateOnlyForDisplay(date, "en-US") : "—";
}

/** Each row's own amount is formatted in that invoice's own currency — never summed across rows (Section 13's own explicit invariant; see also the Overview's own currency-agnostic unpaid COUNT). */
export function ClientInvoicesTab({ clientId, invoices }: { clientId: string; invoices: ClientInvoiceRow[] }) {
  if (invoices.length === 0) {
    return (
      <EmptyState
        title="No invoices yet"
        description="Invoices for this client will appear here."
        action={
          <Link href={`/invoices/new?clientId=${clientId}`} className={PRIMARY_LINK_CLASSES}>
            Create invoice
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
              <TableHeaderCell>Invoice #</TableHeaderCell>
              <TableHeaderCell>Status</TableHeaderCell>
              <TableHeaderCell>Date</TableHeaderCell>
              <TableHeaderCell>Due</TableHeaderCell>
              <TableHeaderCell align="right">Amount</TableHeaderCell>
            </tr>
          </TableHead>
          <TableBody>
            {invoices.map((invoice) => {
              const documentDate = getInvoiceDocumentDateField(invoice.status);
              return (
                <TableRow key={invoice.id}>
                  <TableCell emphasis>
                    <Link href={`/invoices/${invoice.id}/edit`} className={ACTION_LINK_CLASSES}>
                      {invoice.invoiceNumber}
                    </Link>
                  </TableCell>
                  <TableCell>
                    <StatusBadge status={invoice.status} label={formatInvoiceStatusLabel(invoice.status)} />
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-col">
                      <span className="text-text-muted text-xs font-medium">{documentDate.label}</span>
                      <span>
                        {documentDate.field === "createdAt" ? (
                          <InvoiceCreatedDate createdAt={invoice.createdAt} />
                        ) : (
                          formatDate(invoice.issueDate)
                        )}
                      </span>
                    </div>
                  </TableCell>
                  <TableCell>{formatDate(invoice.dueDate)}</TableCell>
                  <TableCell align="right">{formatCurrency(Number(invoice.amount), invoice.currency)}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>

      <RecordCardList>
        {invoices.map((invoice) => {
          const documentDate = getInvoiceDocumentDateField(invoice.status);
          return (
            <RecordCard key={invoice.id}>
              <RecordCardField
                label="Invoice #"
                value={
                  <Link href={`/invoices/${invoice.id}/edit`} className={ACTION_LINK_CLASSES}>
                    {invoice.invoiceNumber}
                  </Link>
                }
                emphasis
              />
              <RecordCardField
                label="Status"
                value={<StatusBadge status={invoice.status} label={formatInvoiceStatusLabel(invoice.status)} />}
              />
              <RecordCardField
                label={documentDate.label}
                value={
                  documentDate.field === "createdAt" ? (
                    <InvoiceCreatedDate createdAt={invoice.createdAt} />
                  ) : (
                    formatDate(invoice.issueDate)
                  )
                }
              />
              <RecordCardField label="Due" value={formatDate(invoice.dueDate)} />
              <RecordCardField label="Amount" value={formatCurrency(Number(invoice.amount), invoice.currency)} />
            </RecordCard>
          );
        })}
      </RecordCardList>
    </>
  );
}
