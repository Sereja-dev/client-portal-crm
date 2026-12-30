"use client";

import { useRef, useState } from "react";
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
 *
 * `issuePending`/`formPending` close a second, narrower gap: Save and
 * Issue are two independent Server Action calls that can otherwise be
 * dispatched back-to-back from the same mount (click Issue on a clean
 * form, then — while that request is still outstanding — click Save
 * before Issue resolves). updateQuoteAction's own final write re-applies
 * `status: "DRAFT"` only when ITS OWN start-of-transaction read saw SENT
 * (`wasSent`) — it does not re-check status at write time — so if
 * sendQuoteAction's DRAFT->SENT transaction commits in between
 * updateQuoteAction's read and write, the row ends up SENT (from Issue)
 * with Save's own, separately-submitted content fields layered on top,
 * and neither one's own "could not be..." error path ever fires to
 * surface that interleaving.
 *
 * `issuePending` fed into QuoteForm's own new `disabled` prop is the
 * load-bearing half of this: nothing else stops Save from being clicked
 * while Issue is outstanding. `formPending` fed into QuoteSendControl's
 * `disabled` is deliberate defense-in-depth, not strictly load-bearing
 * today — QuoteForm's handleSubmit already calls dismissErrors()
 * synchronously on every submit attempt (onDirtyChange routes through
 * the same call), so `dirty` itself already flips true, and therefore
 * already disables Issue, the instant Save is clicked, before
 * `formPending` even has a chance to. Keeping `formPending` here too
 * means this direction stays correct even if that eager-dismissErrors()
 * timing ever changes. Making the two buttons mutually exclusive at the
 * UI level closes the single-session path to this race without touching
 * either Server Action's own transaction or guard logic — see this
 * task's own follow-up report for why the deeper, multi-session version
 * of this race (two different sessions, not just two buttons in one
 * mount) is a server-side optimistic-concurrency gap outside what a
 * client-only change can close.
 *
 * F1.2D.2B — `operationLockRef` closes the one gap the paragraph above
 * still leaves open: `dirty`/`formPending`/`issuePending` are all
 * ordinary state, fed by an effect reacting to each child's own
 * `pending` flag — correct eventually, but never faster than a render.
 * A user's next click or Enter-press can land inside that exact gap
 * (independent review §5). This ref is claimed synchronously, by
 * whichever of Save/Issue's own handler runs first, before either one
 * touches any state at all, so the other side's own same-tick attempt
 * sees it already held and bails immediately — no render, no effect,
 * no timing dependency. A plain per-mount ref, not a global lock: it
 * lives and dies with this one panel instance, exactly like `dirty`/
 * `formPending`/`issuePending` already do.
 */
export function QuoteDraftPanel({
  quoteId,
  expectedUpdatedAt,
  recipientType,
  action,
  leads,
  clients,
  currencyOptions,
  defaultValues,
  companyDisplayName,
}: {
  quoteId: string;
  /** F1.2D.2A — this Quote's own `updatedAt` as the edit page rendered it, forwarded to QuoteSendControl as its required revision token; `action` below is separately already bound with the same value by the page. */
  expectedUpdatedAt: string;
  recipientType: "CLIENT" | "LEAD";
  action: (input: QuoteWritableInput) => Promise<CreateQuoteResult | UpdateQuoteResult>;
  leads: QuoteTargetOption[];
  clients: QuoteTargetOption[];
  currencyOptions: readonly string[];
  defaultValues?: QuoteFormDefaults;
  companyDisplayName?: string;
}) {
  const [dirty, setDirty] = useState(false);
  const [formPending, setFormPending] = useState(false);
  const [issuePending, setIssuePending] = useState(false);
  // F1.2D.2A follow-up — a Save conflict (see QuoteForm's own `conflict`
  // state doc comment) must also block Issue quote: the user has not
  // yet reviewed the latest persisted content, so Issue must not be
  // allowed to run on it either until the explicit "Load latest
  // version" reload resolves it.
  const [saveConflict, setSaveConflict] = useState(false);
  const operationLockRef = useRef<"save" | "issue" | null>(null);

  function acquireLock(kind: "save" | "issue"): boolean {
    if (operationLockRef.current !== null) return false;
    operationLockRef.current = kind;
    return true;
  }
  function releaseLock() {
    operationLockRef.current = null;
  }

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
        onPendingChange={setFormPending}
        onConflictChange={setSaveConflict}
        disabled={issuePending}
        onAcquireLock={acquireLock}
        onReleaseLock={releaseLock}
      />
      <QuoteSendControl
        quoteId={quoteId}
        expectedUpdatedAt={expectedUpdatedAt}
        recipientType={recipientType}
        disabled={dirty || formPending || saveConflict}
        onPendingChange={setIssuePending}
        onAcquireLock={acquireLock}
        onReleaseLock={releaseLock}
      />
    </>
  );
}
