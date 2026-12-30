"use client";

import { useState } from "react";
import { QuoteForm, type QuoteFormDefaults, type QuoteTargetOption } from "./quote-form";
import { QuoteSendControl } from "./quote-send-control";
import type { CreateQuoteResult, UpdateQuoteResult } from "@/app/(dashboard)/quotes/actions";
import type { QuoteWritableInput } from "@/lib/validation/quote";

/**
 * F1.2D.2 follow-up — the small client-side coordinator between the DRAFT
 * edit form and Issue quote, mirroring InvoiceDraftPanel's own identical
 * `dirty` pattern exactly (see that component's header comment for the
 * full reasoning, including why `dirty` never needs to reset to false
 * within one mount: QuoteForm's own handleSubmit navigates away to
 * /quotes on every successful save, so "saved, still on this page, now
 * clean again" is not a reachable state here either — a failed save, by
 * contrast, leaves the user on this same page with `dirty` still true,
 * correctly keeping Issue quote disabled).
 *
 * Before this existed, QuoteSendControl's own `disabled` prop was never
 * actually supplied by its caller — a user could edit a DRAFT Quote's
 * amount/line items/recipient, leave the edit unsaved, and click Issue
 * quote, which issues whatever is currently PERSISTED (sendQuoteAction
 * takes only the Quote id and re-reads the row itself) while the screen
 * still shows the unsaved, never-issued edit. Wiring `dirty` here closes
 * that gap without touching sendQuoteAction, the persisted SENT enum, or
 * any lifecycle guard.
 */
export function QuoteDraftPanel({
  quoteId,
  recipientType,
  action,
  leads,
  clients,
  currencyOptions,
  defaultValues,
  companyDisplayName,
}: {
  quoteId: string;
  recipientType: "CLIENT" | "LEAD";
  action: (input: QuoteWritableInput) => Promise<CreateQuoteResult | UpdateQuoteResult>;
  leads: QuoteTargetOption[];
  clients: QuoteTargetOption[];
  currencyOptions: readonly string[];
  defaultValues?: QuoteFormDefaults;
  companyDisplayName?: string;
}) {
  const [dirty, setDirty] = useState(false);

  return (
    <>
      <QuoteForm
        action={action}
        leads={leads}
        clients={clients}
        currencyOptions={currencyOptions}
        defaultValues={defaultValues}
        companyDisplayName={companyDisplayName}
        submitLabel="Save changes"
        pendingLabel="Saving…"
        successToast="Quote updated"
        onDirtyChange={() => setDirty(true)}
      />
      <QuoteSendControl quoteId={quoteId} recipientType={recipientType} disabled={dirty} />
    </>
  );
}
