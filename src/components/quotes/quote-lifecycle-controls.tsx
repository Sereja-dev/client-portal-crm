"use client";

import { useRef, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/confirm-dialog";
import { ConvertToInvoiceDialog, type ConvertToInvoiceDialogHandle } from "@/components/quotes/convert-to-invoice-dialog";
import { useToast } from "@/components/toast/toast-provider";
import {
  reopenQuoteAction,
  archiveQuoteAction,
  unarchiveQuoteAction,
  convertQuoteToInvoiceAction,
} from "@/app/(dashboard)/quotes/actions";
import { isQuoteConverted } from "@/lib/quotes/status";
import type { QuoteStatusValue } from "@/lib/validation/quote";

const RATE_LIMIT_MESSAGE = "Too many requests. Please try again later.";
const GENERIC_ERROR = "Something went wrong. Please try again.";

// Document Actions — Quote Duplicate + PDF. Non-destructive, outline-link
// styling (matching InvoiceLifecycleControls' own identical "Duplicate as
// new draft" link treatment) — neither action ever mutates this Quote, so
// neither is ever styled as a destructive/danger control.
const SECONDARY_LINK_CLASSES =
  "border-border-strong bg-surface text-text-primary focus-visible:ring-focus-ring inline-flex items-center rounded-md border px-4 py-2 text-sm font-medium transition-colors hover:bg-[var(--hover)] focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2";

/**
 * Quotes / Estimates Phase 3 (Staff UI) §H/§I/§J/§L — the lifecycle
 * action surface for an existing, non-DRAFT-form Quote (i.e. rendered
 * alongside QuoteReadOnlyView). "Issue quote" (§H, formerly "Mark as
 * sent" — F1.2D.2) is deliberately NOT here — that transition only ever
 * applies to a DRAFT Quote, which never
 * reaches this component at all (a DRAFT Quote always shows the editable
 * QuoteForm instead); see QuoteSendControl, rendered by the edit page
 * directly alongside that still-live form, matching Invoice's own
 * InvoiceDraftPanel precedent of keeping the Issue/Send controls beside
 * the form rather than duplicating them into the read-only surface.
 */
export function QuoteLifecycleControls({
  quoteId,
  expectedUpdatedAt,
  status,
  expired,
  convertedInvoiceId,
  archivedAt,
  clientId,
  projects,
}: {
  quoteId: string;
  /** F1.2D.2A — this Quote's own `updatedAt` as the page last rendered it; required by reopenQuoteAction/archiveQuoteAction/unarchiveQuoteAction/convertQuoteToInvoiceAction as their revision token. See each action's own doc comment in src/app/(dashboard)/quotes/actions.ts. */
  expectedUpdatedAt: string;
  status: QuoteStatusValue;
  /**
   * Whether this Quote is currently derived-EXPIRED, computed ONCE,
   * server-side, by the page that renders this component (via
   * isQuoteExpired()) and passed down as a plain boolean — never
   * recomputed here from validUntil/organizationTimezone (F1.2C pre-push
   * hardening §5). This is a deliberate SSR/hydration-safety fix: this
   * component is the one "use client" surface in the Quote domain that
   * gates a real control's visibility (Reopen) on expiration, and an
   * independent, client-side isQuoteExpired() call here would evaluate
   * its own fresh `new Date()` at hydration time, moments after the
   * server's own render — a real (if narrow) risk of the two disagreeing
   * right at organization-local midnight. Taking the already-computed
   * value as a prop instead removes that risk entirely: the identical
   * value is embedded in the RSC payload for both the SSR and the
   * initial client render, so there is nothing left to disagree about.
   * Server-side action guards (reopenQuoteAction, etc.) remain the sole
   * authority at the actual moment of submission — this prop only ever
   * controls what the UI offers to click, never what the server accepts.
   */
  expired: boolean;
  convertedInvoiceId: string | null;
  archivedAt: Date | null;
  /** Only present when status === APPROVED and not yet converted — the page never passes this otherwise. */
  clientId: string | null;
  /** Only same-org Projects belonging to `clientId` — pre-filtered by the page (§L). */
  projects: { id: string; name: string }[];
}) {
  const router = useRouter();
  const { showToast } = useToast();
  const [pending, startTransition] = useTransition();
  const archiveDialogRef = useRef<ConfirmDialogHandle>(null);
  const convertDialogRef = useRef<ConvertToInvoiceDialogHandle>(null);

  const converted = isQuoteConverted({ convertedInvoiceId });
  const isArchived = archivedAt !== null;

  const canReopen = !converted && (status === "DECLINED" || (status === "SENT" && expired));
  const canConvert = !converted && status === "APPROVED" && clientId !== null;

  function runReopen() {
    startTransition(async () => {
      const result = await reopenQuoteAction(quoteId, expectedUpdatedAt);
      if (result.ok) {
        showToast("Quote reopened as a draft");
        router.refresh();
        return;
      }
      if (result.reason === "rate_limited") {
        showToast(RATE_LIMIT_MESSAGE, "error");
      } else {
        showToast("This quote could not be reopened — it may have changed elsewhere. Refresh and try again.", "error");
        router.refresh();
      }
    });
  }

  function runArchiveToggle(archive: boolean) {
    startTransition(async () => {
      const result = archive
        ? await archiveQuoteAction(quoteId, expectedUpdatedAt)
        : await unarchiveQuoteAction(quoteId, expectedUpdatedAt);
      if (result.ok) {
        showToast(archive ? "Quote archived" : "Quote unarchived");
        router.refresh();
        return;
      }
      if (result.reason === "rate_limited") {
        showToast(RATE_LIMIT_MESSAGE, "error");
      } else if (result.reason === "conflict") {
        showToast("This quote has changed since you opened it. Refresh and try again.", "error");
        router.refresh();
      } else {
        showToast(GENERIC_ERROR, "error");
      }
    });
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      {canReopen && (
        <Button type="button" variant="secondary" disabled={pending} loading={pending} onClick={runReopen}>
          Reopen quote
        </Button>
      )}
      {canConvert && (
        <>
          <Button type="button" onClick={() => convertDialogRef.current?.open()}>
            Convert to invoice
          </Button>
          <ConvertToInvoiceDialog
            ref={convertDialogRef}
            quoteId={quoteId}
            expectedUpdatedAt={expectedUpdatedAt}
            projects={projects}
            action={convertQuoteToInvoiceAction}
          />
        </>
      )}
      {isArchived ? (
        <Button type="button" variant="secondary" disabled={pending} onClick={() => runArchiveToggle(false)}>
          Unarchive
        </Button>
      ) : (
        <>
          <Button type="button" variant="secondary" disabled={pending} onClick={() => archiveDialogRef.current?.open()}>
            Archive
          </Button>
          <ConfirmDialog
            ref={archiveDialogRef}
            title="Archive quote"
            description="Archived quotes are hidden from the default list. You can unarchive it later."
            confirmLabel="Archive"
            onConfirm={() => runArchiveToggle(true)}
          />
        </>
      )}
      {/* Document Actions — Quote Duplicate + PDF. Always rendered,
          regardless of status/archivedAt/convertedInvoiceId: neither
          mutates this Quote, so neither needs a lifecycle gate the way
          Reopen/Convert/Archive do (see this component's own
          SECONDARY_LINK_CLASSES comment above). */}
      <a href={`/api/quotes/${quoteId}/pdf`} className={SECONDARY_LINK_CLASSES}>
        Download PDF
      </a>
      <Link href={`/quotes/${quoteId}/duplicate`} className={SECONDARY_LINK_CLASSES}>
        Duplicate as new draft
      </Link>
    </div>
  );
}
