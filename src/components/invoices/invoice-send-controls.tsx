"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/toast/toast-provider";
import { useReportPendingState } from "@/components/forms/use-report-pending-state";
import { sendInvoiceEmailAction } from "@/app/(dashboard)/invoices/[id]/edit/send-email-actions";
import type { InvoiceEmailAttemptSummary } from "@/lib/invoices/email/attempt-history";

function statusLabel(status: InvoiceEmailAttemptSummary["status"]): string {
  if (status === "ACCEPTED") return "Accepted by provider";
  if (status === "FAILED") return "Failed";
  if (status === "UNKNOWN") return "Status unknown";
  return "Sending";
}

export function InvoiceSendControls({
  invoiceId,
  invoiceNumber,
  expectedUpdatedAt,
  disabled = false,
  attempts = [],
}: {
  invoiceId: string;
  invoiceNumber: string;
  expectedUpdatedAt?: string;
  disabled?: boolean;
  attempts?: InvoiceEmailAttemptSummary[];
}) {
  const router = useRouter();
  const { showToast } = useToast();
  const [pending, startTransition] = useTransition();
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const dialogRef = useRef<ConfirmDialogHandle>(null);
  const isIssueAndSend = expectedUpdatedAt !== undefined;
  const latest = attempts[0];
  const acknowledgeUnknownId = latest?.status === "UNKNOWN" ? latest.id : undefined;

  // F1.2D.2D.1 independent review §2/§3 — same reasoning as
  // InvoiceIssueControls' own identical addition.
  const { markPendingNow, markSettledNow } = useReportPendingState(pending);

  function runSend() {
    // Synchronous, immediately before startTransition — see
    // useReportPendingState's own doc comment for why this exact spot.
    markPendingNow();
    startTransition(async () => {
      let result: Awaited<ReturnType<typeof sendInvoiceEmailAction>>;
      try {
        result = await sendInvoiceEmailAction(invoiceId, idempotencyKey, expectedUpdatedAt, acknowledgeUnknownId);
      } catch {
        markSettledNow();
        showToast("Could not send this invoice — try again.", "error");
        return;
      }

      // F1.2D.2D.1 independent review (post-§3 correction) — see
      // InvoiceIssueControls' own identical comment: released
      // unconditionally here, including on success, since the mutation
      // has already fully committed or definitively failed by this
      // exact line either way.
      markSettledNow();

      if (result.ok) {
        setIdempotencyKey(crypto.randomUUID());
        if (result.outcome === "ACCEPTED") {
          showToast(result.invoiceFinalizedAt ? "Invoice issued and accepted for sending" : "Invoice accepted for sending");
        } else if (result.outcome === "FAILED") {
          showToast(result.invoiceFinalizedAt ? "Invoice issued, but the email could not be sent." : "The email could not be sent — you can retry.", "error");
        } else if (result.outcome === "UNKNOWN") {
          showToast(result.invoiceFinalizedAt ? "Invoice issued. Email status is unknown — check before retrying." : "Email status is unknown — retrying may send a duplicate.", "error");
        } else {
          showToast("Invoice issued, but the email could not be sent. Retry from this invoice page.", "error");
        }
        router.refresh();
        return;
      }

      if (result.error === "NOT_FOUND" || result.error === "STALE_VERSION") {
        showToast("This invoice changed elsewhere — refreshing…", "error");
        router.refresh();
      } else if (result.error === "FORBIDDEN") {
        showToast("Only the organization owner can send invoices.", "error");
      } else if (result.error === "RATE_LIMITED") {
        showToast("Too many requests. Please try again later.", "error");
      } else if (result.error === "EMAIL_NOT_CONFIGURED") {
        showToast("Invoice email is not configured — contact support.", "error");
      } else if (result.error === "NO_RECIPIENT_EMAIL" || result.error === "INVALID_RECIPIENT_EMAIL") {
        showToast("Add a valid email address to this client before sending.", "error");
      } else if (result.error === "ALREADY_PENDING") {
        showToast("An email attempt is already in progress.", "error");
        router.refresh();
      } else if (result.error === "UNKNOWN_ACKNOWLEDGEMENT_REQUIRED" || result.error === "INVALID_UNKNOWN_ACKNOWLEDGEMENT") {
        showToast("The previous email's status is unknown. Refresh and confirm the resend warning.", "error");
        router.refresh();
      } else if (result.error === "ARCHIVE_NOT_AVAILABLE") {
        showToast("The archived invoice PDF is unavailable — contact support.", "error");
      } else if (result.error === "STORAGE_LIMIT_REACHED") {
        // Aqenra Free plan — distinct from ARCHIVE_NOT_AVAILABLE above:
        // this invoice was never issued at all (it stays DRAFT), because
        // there was no room for its PDF — not a corrupted/missing
        // archive on an already-issued invoice.
        showToast("Your storage limit has been reached. Delete unnecessary files, then try issuing this invoice again.", "error");
      } else if (result.error === "STORAGE_RESERVATION_LOST") {
        // Distinct from STORAGE_LIMIT_REACHED above: the reservation was
        // lost, but a fresh re-check found the organization is not
        // actually full — this simply took too long.
        showToast("This took longer than expected — try issuing this invoice again.", "error");
      } else {
        showToast("Could not send this invoice — try again.", "error");
      }
    });
  }

  const buttonLabel = isIssueAndSend ? "Issue & Send" : latest?.status === "ACCEPTED" ? "Resend invoice" : "Send invoice";
  const unknownWarning = acknowledgeUnknownId
    ? "The previous email's status is unknown. It may already have been accepted, so resending can create a duplicate."
    : null;

  return (
    <div className="space-y-3">
      {disabled && <p className="text-warning text-sm">Save changes before issuing and sending.</p>}
      <Button
        type="button"
        disabled={disabled || pending || latest?.status === "PENDING"}
        loading={pending}
        onClick={() => dialogRef.current?.open()}
        variant="secondary"
      >
        {buttonLabel}
      </Button>
      <ConfirmDialog
        ref={dialogRef}
        title={buttonLabel}
        description={unknownWarning ?? `${buttonLabel} ${invoiceNumber}? The immutable archived PDF will be attached to the email.`}
        confirmLabel={acknowledgeUnknownId ? "Resend anyway" : buttonLabel}
        destructive={Boolean(acknowledgeUnknownId) || isIssueAndSend}
        onConfirm={runSend}
      />

      {attempts.length > 0 && (
        <div>
          <h3 className="text-text-secondary text-sm font-medium">Email attempts</h3>
          <ul className="mt-2 space-y-2 text-sm">
            {attempts.map((attempt) => (
              <li key={attempt.id} className="border-border-default text-text-secondary rounded border px-3 py-2">
                <span className="text-text-primary font-medium">{statusLabel(attempt.status)}</span>
                <span className="text-text-muted mx-2">·</span>
                <span>{attempt.recipientEmail}</span>
                <span className="text-text-muted mx-2">·</span>
                <time dateTime={attempt.attemptedAt.toISOString()}>{attempt.attemptedAt.toLocaleString("en-US")}</time>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
