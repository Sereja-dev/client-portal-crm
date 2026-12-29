"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/toast/toast-provider";
import { sendQuoteAction } from "@/app/(dashboard)/quotes/actions";

const RATE_LIMIT_MESSAGE = "Too many requests. Please try again later.";

/**
 * Quotes / Estimates Phase 3 (Staff UI) §H — rendered only for a DRAFT
 * Quote, directly beside the still-editable QuoteForm (never inside
 * QuoteLifecycleControls — see that component's own header comment for
 * why). Labeled "Issue quote," not "Send," and the helper text below it
 * says explicitly that no email is delivered — sendQuoteAction only ever
 * flips DRAFT -> SENT and snapshots a recipient name/email it resolves
 * itself; it never calls Resend or generates a PDF (both out of this
 * phase's scope; F1.2D.2 renamed this control's own user-facing wording
 * from "Mark as sent"/"Send" to "Issue"/"Issued" for exactly this
 * reason, without changing the persisted SENT enum value or
 * sendQuoteAction's own behavior at all). `disabled` lets the caller
 * (the edit page, via the same `dirty` state InvoiceDraftPanel's own
 * Issue/Send controls already key off) block sending while the form has
 * unsaved local edits still showing.
 */
export function QuoteSendControl({
  quoteId,
  disabled = false,
  recipientType,
}: {
  quoteId: string;
  disabled?: boolean;
  /**
   * Whether this Quote's own stored target is a Client or a Lead —
   * already available to every caller from the same Quote row it reads
   * clientId/leadId from, so passing it here is not extra data
   * plumbing. Drives which of the two accurate helper-text variants
   * below is shown (F1.2D.2 §5): a Client-targeted Quote becomes
   * Portal-visible once issued (to a Client who already has Portal
   * access — confirmed via getPortalQuotes' own clientId-scoped query,
   * src/lib/client-portal/queries.ts), a Lead-targeted one never does
   * (Leads cannot hold a PortalUser — PortalUser.clientId is required),
   * so only the PDF download remains as the actual way to share it.
   */
  recipientType: "CLIENT" | "LEAD";
}) {
  const router = useRouter();
  const { showToast } = useToast();
  const [pending, startTransition] = useTransition();

  function run() {
    startTransition(async () => {
      const result = await sendQuoteAction(quoteId);
      if (result.ok) {
        showToast("Quote issued");
        router.refresh();
        return;
      }
      if (result.reason === "rate_limited") {
        showToast(RATE_LIMIT_MESSAGE, "error");
      } else {
        showToast(
          "This quote could not be issued — check its valid-until date, or it may have changed elsewhere.",
          "error",
        );
        router.refresh();
      }
    });
  }

  return (
    <div className="border-border-default mt-6 border-t pt-6">
      <Button type="button" disabled={disabled || pending} loading={pending} onClick={run}>
        Issue quote
      </Button>
      <p className="text-text-muted mt-2 text-xs">
        {recipientType === "CLIENT"
          ? "Issuing this quote makes it available to clients who already have portal access. No email is sent."
          : "Issuing this quote does not send an email. Download the PDF to share it with your lead."}
      </p>
    </div>
  );
}
