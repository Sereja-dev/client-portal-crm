"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/confirm-dialog";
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
 *
 * F1.2D.2C independent review — `issueReviewRequired` closes a defect
 * confirmed by direct reproduction: QuoteSendControl's own failure
 * paths used to call `router.refresh()` directly, reasoning that the
 * control itself holds no local field state to corrupt — true in
 * isolation, but QuoteForm (this panel's OTHER child, mounted right
 * alongside it) DOES hold local field state that a prop refresh never
 * resynchronizes (the same mechanism QuoteForm's own `conflict` state
 * was built to guard against). A refresh there silently advanced the
 * token QuoteSendControl's own next plain click would submit, while
 * the screen kept showing whatever QuoteForm's local state already
 * held — reproduced directly: a colleague's real, saved edit got
 * issued by a second, entirely unreviewed click. QuoteSendControl now
 * never refreshes on any failure path; it reports here instead, and
 * this panel locks BOTH controls down behind the exact same
 * explicit-reload pattern QuoteForm's own `conflict` banner already
 * uses — reusing `dirty` for the identical discard-warning decision —
 * so neither Save nor Issue can run again until a genuine full reload
 * has shown the user the document they are actually about to act on.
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
  const [issueReviewRequired, setIssueReviewRequired] = useState(false);
  const operationLockRef = useRef<"save" | "issue" | null>(null);
  const reloadConfirmRef = useRef<ConfirmDialogHandle>(null);

  function acquireLock(kind: "save" | "issue"): boolean {
    if (operationLockRef.current !== null) return false;
    operationLockRef.current = kind;
    return true;
  }
  function releaseLock() {
    operationLockRef.current = null;
  }

  /**
   * F1.2D.2C independent review — the explicit, user-initiated way out
   * of `issueReviewRequired`, mirroring QuoteForm's own identical
   * `loadLatestVersion` exactly: a genuine full document reload (never
   * `router.refresh()`), warning first if `dirty` since this discards
   * any unsaved local edit.
   */
  function loadLatestVersion() {
    if (dirty) {
      reloadConfirmRef.current?.open();
      return;
    }
    window.location.reload();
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
        disabled={issuePending || issueReviewRequired}
        onAcquireLock={acquireLock}
        onReleaseLock={releaseLock}
      />
      <QuoteSendControl
        quoteId={quoteId}
        expectedUpdatedAt={expectedUpdatedAt}
        recipientType={recipientType}
        disabled={dirty || formPending || saveConflict || issueReviewRequired}
        onPendingChange={setIssuePending}
        onAcquireLock={acquireLock}
        onReleaseLock={releaseLock}
        onReviewRequired={() => setIssueReviewRequired(true)}
      />
      {issueReviewRequired && (
        <div className="border-danger bg-danger-subtle text-danger mt-4 rounded-md border px-4 py-3 text-sm" role="alert">
          <p>This quote&apos;s issuance could not be confirmed. Review the latest version before trying again.</p>
          <Button type="button" variant="secondary" className="mt-3" onClick={loadLatestVersion}>
            Load latest version
          </Button>
        </div>
      )}
      <ConfirmDialog
        ref={reloadConfirmRef}
        title="Discard unsaved changes?"
        description="Loading the latest version will discard the changes you've typed here. This cannot be undone."
        confirmLabel="Discard and load latest"
        destructive
        onConfirm={() => window.location.reload()}
      />
    </>
  );
}
