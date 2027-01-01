"use client";

import { useEffect, useRef, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/toast/toast-provider";
import { useReportPendingState } from "@/components/forms/use-report-pending-state";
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
 * sendQuoteAction's own behavior at all). `disabled` is supplied by
 * QuoteDraftPanel's own `dirty` state (F1.2D.2 follow-up — mirroring
 * InvoiceIssueControls/InvoiceSendControls' identical "Save changes
 * before issuing" warning exactly) — while disabled, the warning
 * replaces the recipient-specific helper text below rather than sitting
 * alongside it, since that text can otherwise describe a target
 * (Client/Lead) the user has since changed but not yet saved.
 */
export function QuoteSendControl({
  quoteId,
  expectedUpdatedAt,
  disabled = false,
  recipientType,
  onPendingChange,
  onAcquireLock,
  onReleaseLock,
  onReviewRequired,
}: {
  quoteId: string;
  /** F1.2D.2A — this Quote's own `updatedAt` as the edit page rendered it; see sendQuoteAction's own doc comment for the full revision-token mechanism this closes (stale issuance after a concurrent edit/archive/reopen). */
  expectedUpdatedAt: string;
  disabled?: boolean;
  /**
   * F1.2D.2 follow-up — reports this control's own in-flight state up to
   * QuoteDraftPanel, so it can disable QuoteForm's own Save button while
   * an issue request is outstanding (closing the one single-session
   * window where a Save already in flight — or about to be sent — could
   * interleave with sendQuoteAction's own DRAFT->SENT transaction on the
   * same row; see QuoteDraftPanel's own header comment). Never used to
   * gate this control itself — `disabled || pending` below already does
   * that, unchanged.
   */
  onPendingChange?: (pending: boolean) => void;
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
  /**
   * F1.2D.2B — the same synchronous, shared mutual-exclusion claim
   * QuoteForm's own identical props document in full; QuoteDraftPanel is
   * this control's only caller and always supplies both.
   */
  onAcquireLock?: (kind: "save" | "issue") => boolean;
  onReleaseLock?: () => void;
  /**
   * F1.2D.2C independent review — fires on EVERY failure path here that
   * is not a definite, content-unrelated rejection (rate limiting):
   * sendQuoteAction rejecting outright (network loss — the real outcome
   * unknown) and sendQuoteAction returning a controlled failure whose
   * cause may be a concurrent content change (e.g. "conflict",
   * "invalid_transition" after someone else's edit). Both previously
   * called `router.refresh()` directly — safe in isolation (this
   * control holds no field state of its own), but QuoteDraftPanel's
   * sibling QuoteForm DOES hold mounted local field state that a prop
   * refresh never resynchronizes (the exact F1.2D.2A mechanism). A
   * refresh here silently advances the token this control's own next
   * click would submit, from underneath a screen that may still be
   * showing someone else's superseded content — the next plain click
   * would then issue THAT unseen newer document. QuoteDraftPanel uses
   * this callback to lock the whole panel down behind the EXISTING
   * explicit-reload pattern instead of ever calling refresh itself.
   */
  onReviewRequired?: () => void;
}) {
  const router = useRouter();
  const { showToast } = useToast();
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    onPendingChange?.(pending);
  }, [pending, onPendingChange]);

  // F1.2D.2D.1 independent review §2/§3 — the CONFIRMED race: Issue is a
  // genuinely in-flight mutation that a clean (not dirty) Quote can have
  // outstanding, which the dashboard navigation guard's own, separate
  // dirty-tracking has no way to see on its own. See
  // useReportPendingState's own doc comment.
  const { markPendingNow, markSettledNow } = useReportPendingState(pending);

  // F1.2D.2B — mirrors QuoteForm's own identical `submitLockRef`: a
  // plain ref, not state, so a second rapid click (true double-click, or
  // a click landing in the gap before `pending` itself has re-rendered)
  // is rejected synchronously, inside this exact call, rather than
  // relying on the Button's own `disabled` prop having already committed.
  const issueLockRef = useRef(false);

  function run() {
    if (disabled || issueLockRef.current) return;
    if (onAcquireLock && !onAcquireLock("issue")) return;
    issueLockRef.current = true;
    // F1.2D.2D.1 independent review §3 — marked synchronously, in the
    // same synchronous block that is about to call `startTransition`
    // (guaranteed, from here, to actually flip `pending` true on React's
    // very next render) — see QuoteForm's own identical placement and
    // its doc comment for why this exact spot, not any earlier
    // bail-out-prone point, is what keeps this self-correcting rather
    // than ever risking a permanently-stuck block.
    markPendingNow();
    startTransition(async () => {
      let result: Awaited<ReturnType<typeof sendQuoteAction>>;
      try {
        result = await sendQuoteAction(quoteId, expectedUpdatedAt);
      } catch {
        // F1.2D.2C independent review — sendQuoteAction rejected or
        // threw instead of resolving with a controlled result (confirmed
        // by reproduction to otherwise trip the nearest route error
        // boundary). The real outcome is unknown — never assumed to be
        // a failure, never retried automatically. Deliberately does NOT
        // call router.refresh(): a refresh here would silently advance
        // the token a bare next click submits, while QuoteForm's own
        // mounted field state (a sibling under the same QuoteDraftPanel)
        // stays exactly as it was — confirmed by direct reproduction to
        // let an unreviewed second click issue whatever a concurrent
        // Save had actually persisted, invisibly to this screen.
        // onReviewRequired locks the whole panel behind the existing
        // explicit-reload pattern instead.
        issueLockRef.current = false;
        onReleaseLock?.();
        // F1.2D.2D.1 independent review (post-§3 correction) — see
        // QuoteForm's own identical comment on this exact pattern.
        markSettledNow();
        showToast(
          "We couldn't confirm whether this quote was issued. Check the latest version before trying again.",
          "error",
        );
        onReviewRequired?.();
        return;
      }
      if (result.ok) {
        showToast("Quote issued");
        // F1.2D.2B — deliberately never releases issueLockRef/
        // onReleaseLock on this path, mirroring QuoteForm's own identical
        // successful-Save reasoning: router.refresh() re-renders this
        // whole page from the server (swapping this Draft surface for
        // the read-only Issued view entirely), and this control must
        // never briefly become re-clickable on the outgoing Draft page
        // in the gap before that re-render actually lands (independent
        // review §4's own explicit "do not temporarily unlock" requirement).
        // Safe here specifically because this is the genuinely
        // successful path — the user is about to see the real, current,
        // just-issued document, never a stale one.
        router.refresh();
        return;
      }
      issueLockRef.current = false;
      onReleaseLock?.();
      markSettledNow();
      if (result.reason === "rate_limited") {
        showToast(RATE_LIMIT_MESSAGE, "error");
      } else {
        // F1.2D.2C independent review — this branch covers
        // "invalid_transition" and "conflict" alike, and a "conflict"
        // specifically means the Quote's own content changed
        // concurrently (e.g. a colleague's Save) — exactly the same risk
        // as the catch above, reached through a definite server response
        // instead of a network failure. No router.refresh() here either;
        // the same onReviewRequired lockdown applies.
        showToast(
          "This quote could not be issued — check its valid-until date, or it may have changed elsewhere.",
          "error",
        );
        onReviewRequired?.();
      }
    });
  }

  return (
    <div className="border-border-default mt-6 border-t pt-6">
      {disabled && <p className="text-warning mb-2 text-sm">Save changes before issuing.</p>}
      <Button type="button" disabled={disabled || pending} loading={pending} onClick={run}>
        Issue quote
      </Button>
      {!disabled && (
        <p className="text-text-muted mt-2 text-xs">
          {recipientType === "CLIENT"
            ? "Issuing this quote makes it available to clients who already have portal access. No email is sent."
            : "Issuing this quote does not send an email. Download the PDF to share it with your lead."}
        </p>
      )}
    </div>
  );
}
