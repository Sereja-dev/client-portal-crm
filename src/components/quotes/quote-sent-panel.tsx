"use client";

import { useRef, useState } from "react";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/confirm-dialog";
import { Button } from "@/components/ui/button";
import { QuoteForm, type QuoteFormDefaults, type QuoteTargetOption } from "@/components/quotes/quote-form";
import { QuoteReadOnlyView } from "@/components/quotes/quote-read-only-view";
import { QuoteLifecycleControls } from "@/components/quotes/quote-lifecycle-controls";
import type { QuoteReadOnlyLineItem } from "@/components/quotes/quote-read-only-view";
import type { QuoteTargetDisplayInput } from "@/lib/quotes/target-display";
import type { UpdateQuoteResult } from "@/app/(dashboard)/quotes/actions";
import type { QuoteWritableInput } from "@/lib/validation/quote";

/**
 * Aqenra Quotes Phase 3 (Staff UI) §F/§G — a still-live SENT Quote (not
 * yet expired, not converted) is a real, distinct case from both DRAFT
 * (always directly editable, no gate — see the edit page's own DRAFT
 * branch) and every other non-editable status (APPROVED/DECLINED/
 * expired-SENT/converted, which never offer an edit path at all outside
 * Reopen). §G asks the read-only view to show the recipient snapshot for
 * a SENT Quote, so this defaults to that read-only presentation — but
 * §F also requires SENT to stay directly editable, so an "Edit quote"
 * trigger is offered, gated behind an explicit confirmation that spells
 * out the real consequence (saving resets this Quote to Draft and clears
 * the recorded recipient) BEFORE the form itself appears — never a silent
 * mode switch. Once confirmed, this swaps entirely to the same QuoteForm
 * DRAFT/edit uses; there is no partial/inline-editable read-only hybrid.
 */
export function QuoteSentPanel({
  readOnly,
  formAction,
  formDefaults,
  leads,
  clients,
  currencyOptions,
  companyDisplayName,
  quoteId,
  expectedUpdatedAt,
  archivedAt,
  organizationTimezone,
  now,
  expired,
}: {
  readOnly: {
    number: string;
    validUntil: Date | null;
    convertedInvoiceId: string | null;
    target: QuoteTargetDisplayInput;
    title: string | null;
    issueDate: Date;
    recipientName: string | null;
    recipientEmail: string | null;
    lineItems: QuoteReadOnlyLineItem[];
    currency: string;
    subtotal: string;
    discountType: string;
    discountAmount: string | null;
    discountValue: string | null;
    taxRatePercent: string | null;
    taxAmount: string | null;
    taxLabel: string;
    total: string;
    notes: string | null;
  };
  formAction: (input: QuoteWritableInput) => Promise<UpdateQuoteResult>;
  formDefaults: QuoteFormDefaults;
  leads: QuoteTargetOption[];
  clients: QuoteTargetOption[];
  currencyOptions: readonly string[];
  /** Forms Improvement Slice B2 — threaded through to the QuoteForm this panel reveals once editing is confirmed; see QuoteForm's own identical prop doc. */
  companyDisplayName?: string;
  quoteId: string;
  /** F1.2D.2A — this Quote's own `updatedAt` as the edit page rendered it, forwarded to this panel's own QuoteLifecycleControls (Reopen/Archive); `formAction` above is separately already bound with the same value by the page. */
  expectedUpdatedAt: string;
  archivedAt: Date | null;
  /**
   * The owning organization's own persisted timezone, used only for
   * QuoteReadOnlyView's own status badge. This panel is itself a Client
   * Component, and QuoteReadOnlyView/QuoteStatusBadge — reached directly
   * through THIS import, not via a Server Component's own children slot
   * — participate in that same client rendering graph despite declaring
   * no "use client" of their own (F1.2C pre-push hardening §3); `now`
   * below is what keeps their status derivation pinned to the server's
   * own resolved instant instead of a fresh client-side clock read.
   */
  organizationTimezone: string | null;
  /** One shared reference instant for QuoteReadOnlyView's own status badge — see that component's own identical prop doc (F1.2C §3). */
  now: Date;
  /** Always `false` at the one call site that renders this panel (the edit page's own isSentLive branch, which only reaches here when the Quote is not yet expired) — passed down explicitly rather than recomputed here, per QuoteLifecycleControls' own identical prop doc (F1.2C §5). */
  expired: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const editDialogRef = useRef<ConfirmDialogHandle>(null);

  if (editing) {
    return (
      <>
        <p className="border-warning bg-warning-subtle text-warning mb-6 rounded-md border px-4 py-3 text-sm">
          Saving will move this quote back to Draft and clear the recorded recipient.
        </p>
        <QuoteForm
          action={formAction}
          leads={leads}
          clients={clients}
          currencyOptions={currencyOptions}
          defaultValues={formDefaults}
          companyDisplayName={companyDisplayName}
          submitLabel="Save changes"
          pendingLabel="Saving…"
          successToast="Quote updated"
        />
      </>
    );
  }

  return (
    <div className="space-y-6">
      <QuoteReadOnlyView status="SENT" convertedInvoice={null} organizationTimezone={organizationTimezone} now={now} {...readOnly} />
      <div className="border-border-default flex flex-wrap items-center gap-3 border-t pt-6">
        <Button type="button" variant="secondary" onClick={() => editDialogRef.current?.open()}>
          Edit quote
        </Button>
        <QuoteLifecycleControls
          quoteId={quoteId}
          expectedUpdatedAt={expectedUpdatedAt}
          status="SENT"
          expired={expired}
          convertedInvoiceId={readOnly.convertedInvoiceId}
          archivedAt={archivedAt}
          clientId={null}
          projects={[]}
        />
      </div>
      <ConfirmDialog
        ref={editDialogRef}
        title="Edit issued quote"
        description="This quote has already been issued. Saving changes will move it back to Draft and clear the recorded recipient — you'll need to issue it again."
        confirmLabel="Edit anyway"
        onConfirm={() => setEditing(true)}
      />
    </div>
  );
}
