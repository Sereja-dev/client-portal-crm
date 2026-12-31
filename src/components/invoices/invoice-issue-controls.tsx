"use client";

import { useRef, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/toast/toast-provider";
import { useReportPendingState } from "@/components/forms/use-report-pending-state";
import { issueInvoiceAction } from "@/app/(dashboard)/invoices/[id]/edit/issue-actions";

/**
 * Invoice System Official Slice 3, sub-PR 3b — OWNER-only Issue control for
 * a DRAFT invoice, rendered by InvoiceDraftPanel alongside InvoiceForm.
 * `expectedUpdatedAt` is always the page's own render-time
 * `invoice.updatedAt.toISOString()` — never re-fetched client-side. On a
 * stale/conflict/not-draft result this refreshes the page (never retries
 * with the same stale value); no PDF download link exists here — the
 * staff signed-download route is sub-PR 3c's.
 */
export function InvoiceIssueControls({
  invoiceId,
  invoiceNumber,
  expectedUpdatedAt,
  disabled,
}: {
  invoiceId: string;
  invoiceNumber: string;
  expectedUpdatedAt: string;
  disabled: boolean;
}) {
  const router = useRouter();
  const { showToast } = useToast();
  const [pending, startTransition] = useTransition();
  const dialogRef = useRef<ConfirmDialogHandle>(null);

  // F1.2D.2D.1 independent review §2/§3 — a clean, already-saved Invoice
  // can have an Issue request outstanding, exactly the same gap
  // confirmed for Quote's own Issue control; this never had any
  // protection from the dashboard navigation guard at all before this.
  const { markPendingNow, markSettledNow } = useReportPendingState(pending);

  function runIssue() {
    // Synchronous, immediately before startTransition — see
    // useReportPendingState's own doc comment for why this exact spot.
    markPendingNow();
    startTransition(async () => {
      let result: Awaited<ReturnType<typeof issueInvoiceAction>>;
      try {
        result = await issueInvoiceAction(invoiceId, expectedUpdatedAt);
      } catch {
        // A rejected Server Action call (e.g. a network/transport error
        // reaching the server at all) is indistinguishable from any other
        // safe failure here — same generic message, no thrown detail ever
        // surfaced, no automatic retry. useTransition's own pending state
        // still resolves to false once this async callback returns, so
        // the button is never left stuck in a permanently pending state.
        markSettledNow();
        showToast("Could not issue this invoice — try again.", "error");
        return;
      }

      // F1.2D.2D.1 independent review (post-§3 correction) — released
      // synchronously here, unconditionally, including on success:
      // unlike QuoteForm's own deliberate "never release on success"
      // convention (which protects against a second SAVE click on the
      // same, about-to-navigate-away form), this registry exists only
      // to protect against navigating away from a mutation that is
      // still genuinely in flight — and by this exact line, the
      // mutation has already fully committed or definitively failed
      // either way. See useReportPendingState's own doc comment for why
      // `pending` itself cannot be trusted to have already reflected
      // this by the time this line runs.
      markSettledNow();

      if (result.ok) {
        showToast("Invoice issued");
        router.refresh();
        return;
      }

      if (result.error === "STALE_VERSION" || result.error === "CONFLICT" || result.error === "NOT_DRAFT" || result.error === "NOT_FOUND") {
        showToast("This invoice changed elsewhere — refreshing…", "error");
        router.refresh();
        return;
      }

      if (result.error === "FORBIDDEN") {
        showToast("Only the organization owner can issue invoices.", "error");
        return;
      }

      // Aqenra Free plan — distinct from every other failure here: the
      // invoice was never issued because there was no room to archive
      // its PDF, not because of a render/network/permission/database
      // problem. Matches the established "Your storage limit has been
      // reached" phrase (src/lib/billing/enforcement.ts's own
      // REASON_MESSAGES) with the action this specific control needs.
      if (result.error === "STORAGE_LIMIT_REACHED") {
        showToast("Your storage limit has been reached. Delete unnecessary files, then try issuing this invoice again.", "error");
        return;
      }

      // Aqenra Free plan — distinct from the message above: the pipeline
      // simply took longer than expected and lost its reservation, which
      // a fresh re-check confirmed is NOT because storage is full. Never
      // tell the user to delete files for this one.
      if (result.error === "STORAGE_RESERVATION_LOST") {
        showToast("This took longer than expected — try issuing this invoice again.", "error");
        return;
      }

      showToast("Could not issue this invoice — try again.", "error");
    });
  }

  return (
    <div className="flex flex-col items-start gap-2">
      {disabled && <p className="text-warning text-sm">Save changes before issuing.</p>}
      <Button
        type="button"
        disabled={disabled || pending}
        loading={pending}
        onClick={() => dialogRef.current?.open()}
        variant="secondary"
      >
        Issue invoice
      </Button>
      <ConfirmDialog
        ref={dialogRef}
        title="Issue invoice"
        description={`Issue invoice ${invoiceNumber}? This creates a permanent, immutable PDF record and cannot be undone.`}
        confirmLabel="Issue invoice"
        destructive
        onConfirm={runIssue}
      />
    </div>
  );
}
