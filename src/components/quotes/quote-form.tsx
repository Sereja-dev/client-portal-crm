"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/confirm-dialog";
import { FormField, FormLabel, describedByIds, FormErrorMessage } from "@/components/ui/form-field";
import { InvoiceLineItemRow } from "@/components/invoices/invoice-line-item-row";
import { CurrencySelect } from "@/components/invoices/currency-select";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { useToast } from "@/components/toast/toast-provider";
import { withToast } from "@/lib/toast-url";
import { INVOICE_DISCOUNT_TYPES, INVOICE_TAX_LABELS } from "@/lib/validation/invoice";
import { calculateQuoteTotals } from "@/lib/quotes/calculations";
import { formatInvoiceCurrencyAmount } from "@/lib/invoices/currencies";
import { parseDateOnly, formatDateOnlyForDisplay } from "@/lib/invoices/date-only";
import { buildQuotePreviewTotals } from "@/lib/quotes/quote-preview-view-model";
import type { InvoiceLineItemFormValue } from "@/lib/invoices/line-items-form";
import type { QuoteFieldErrors, QuoteItemErrors, QuoteWritableInput } from "@/lib/validation/quote";
import type { CreateQuoteResult, UpdateQuoteResult } from "@/app/(dashboard)/quotes/actions";
import { QuotePreview } from "./quote-preview";
import { deepEqual } from "@/lib/forms/deep-equal";
import { useUnsavedChangesScope } from "@/components/forms/unsaved-changes-scope";
import { useReportDirtyState } from "@/components/forms/use-report-dirty-state";
import { useReportPendingState } from "@/components/forms/use-report-pending-state";

const RATE_LIMIT_MESSAGE = "Too many requests. Please try again later.";
const GENERIC_ERROR = "Something went wrong. Please try again.";

const BLANK_LINE_ITEM: InvoiceLineItemFormValue = { description: "", quantity: "", unitPrice: "" };

/**
 * Forms Improvement Slice B2 — `name` added alongside the existing
 * `label` (the already-formatted "Jane Doe — Acme Inc (jane@acme.com)"
 * string used for the dropdown option text) so the live preview can show
 * a plain target name without parsing that concatenated string back
 * apart. Every caller already has this raw field in hand from its own
 * existing Prisma query (`lead.name`/`client.name`) — this costs no new
 * query, just one more mapped property.
 */
export type QuoteTargetOption = { id: string; label: string; name: string };

export type QuoteFormDefaults = {
  number?: string;
  title?: string;
  /**
   * Which target the form should default its radio to — see quote-form's
   * own header comment for why this matters far more than it looks like
   * it should for an already-reconciled Quote (both leadId and clientId
   * set): defaulting to "lead" here, not "client", is what keeps a no-op
   * save from silently dropping the Lead lineage. The page building these
   * defaults is responsible for setting this to "lead" whenever the
   * source Quote's own leadId is non-null, regardless of clientId.
   */
  targetType?: "lead" | "client";
  leadId?: string;
  clientId?: string;
  issueDate?: string;
  validUntil?: string;
  currency?: string;
  notes?: string;
  discountType?: "NONE" | "PERCENTAGE" | "FIXED";
  discountValue?: string;
  taxRatePercent?: string;
  taxLabel?: "TAX" | "VAT" | "GST";
  items?: InvoiceLineItemFormValue[];
};

/**
 * Forms Improvement Slice C1a — the normalized shape QuoteForm's own
 * dirty-state comparison is built from, covering every Product-
 * editable/submitted field (never presentation state — fieldErrors/
 * itemErrors and every B2-preview-derived value are deliberately
 * excluded; see this component's own `isDirty` comment below). Target
 * is normalized to `{ targetType, targetId }` rather than comparing
 * `leadId`/`clientId` independently — switching target type clears the
 * inactive side immediately (handleTargetTypeChange's own existing
 * behavior), so comparing the inactive side's own value would only ever
 * produce a false dirty reading for a field the user can no longer even
 * see.
 */
export type QuoteDirtySnapshot = {
  targetType: "lead" | "client" | null;
  targetId: string;
  number: string;
  title: string;
  issueDate: string;
  validUntil: string;
  currency: string;
  items: InvoiceLineItemFormValue[];
  discountType: "NONE" | "PERCENTAGE" | "FIXED";
  discountValue: string;
  taxRatePercent: string;
  taxLabel: "TAX" | "VAT" | "GST";
  notes: string;
};

export function buildQuoteDirtySnapshot(values: {
  targetType: "lead" | "client" | null;
  leadId: string;
  clientId: string;
  number: string;
  title: string;
  issueDate: string;
  validUntil: string;
  currency: string;
  items: InvoiceLineItemFormValue[];
  discountType: "NONE" | "PERCENTAGE" | "FIXED";
  discountValue: string;
  taxRatePercent: string;
  taxLabel: "TAX" | "VAT" | "GST";
  notes: string;
}): QuoteDirtySnapshot {
  return {
    targetType: values.targetType,
    targetId: values.targetType === "lead" ? values.leadId : values.targetType === "client" ? values.clientId : "",
    number: values.number,
    title: values.title,
    issueDate: values.issueDate,
    validUntil: values.validUntil,
    currency: values.currency,
    items: values.items,
    discountType: values.discountType,
    // discountValue's own FormField isn't even rendered while
    // discountType is NONE — a leftover/stale string there is never
    // something the user could currently see or have just edited.
    discountValue: values.discountType === "NONE" ? "" : values.discountValue,
    taxRatePercent: values.taxRatePercent,
    taxLabel: values.taxLabel,
    notes: values.notes,
  };
}

/**
 * Quotes / Estimates Phase 3 (Staff UI) — the single Create/Edit Quote
 * form. Deliberately NOT built on useActionState/FormData the way
 * InvoiceForm is: createQuoteAction/updateQuoteAction (Phase 2) already
 * take a plain, already-typed QuoteWritableInput object rather than
 * FormData — their own header comment says exactly this was left open
 * "so a future form layer can adopt whichever shape it needs" — so this
 * component calls `action` directly inside startTransition and manages
 * fieldErrors/itemErrors as local state instead. QuoteItem stays entirely
 * separate from InvoiceLineItem at the persistence layer (each action's
 * own transaction writes only its own table) — reusing InvoiceLineItemRow
 * here is purely a UI-shape reuse (the component takes a generic
 * {description, quantity, unitPrice} value and has no Invoice-specific
 * logic of its own), never a coupling to Invoice persistence.
 *
 * Target: an explicit two-way radio (never two simultaneously "active"
 * selects) — changing it clears the inactive side's value immediately,
 * client-side, and only the active side's id is ever included in the
 * submitted input; the server (resolveQuoteTarget) is still the real
 * authority regardless.
 */
export function QuoteForm({
  action,
  leads,
  clients,
  currencyOptions,
  currencyFallbackNotice,
  defaultValues,
  companyDisplayName,
  submitLabel = "Save quote",
  pendingLabel = "Saving…",
  successToast,
  onDirtyChange,
  onPendingChange,
  onConflictChange,
  disabled: externalDisabled = false,
  onAcquireLock,
  onReleaseLock,
}: {
  action: (input: QuoteWritableInput) => Promise<CreateQuoteResult | UpdateQuoteResult>;
  leads: QuoteTargetOption[];
  clients: QuoteTargetOption[];
  currencyOptions: readonly string[];
  currencyFallbackNotice?: string;
  defaultValues?: QuoteFormDefaults;
  /**
   * Forms Improvement Slice B2 — the company profile's own display name
   * (Organization.name, the same field getCompanyProfile() already
   * returns), shown as the live preview's "From" identity — mirrors
   * InvoiceForm's own identical `companyDisplayName` prop exactly.
   * Optional, with a generic "Your company" placeholder when omitted, so
   * every existing caller of this component (including direct-render
   * unit tests that construct QuoteForm without this prop) keeps working
   * unchanged.
   */
  companyDisplayName?: string;
  submitLabel?: string;
  pendingLabel?: string;
  /**
   * The toast message to show after a successful save, on the way back
   * to /quotes — a plain string, not a callback: this component is
   * always rendered from a Server Component page (new/page.tsx,
   * [id]/edit/page.tsx), and only a real Server Action reference (never
   * an arbitrary closure) can cross that boundary as a prop. Navigation
   * itself always uses router.push (this is a Client Component; `action`
   * itself returns a discriminated-union result, never a redirect —
   * calling next/navigation's own `redirect()` from client code is not
   * the supported pattern useRouter().push() already is here).
   */
  successToast: string;
  /**
   * F1.2D.2 follow-up — fires on every field change, mirroring
   * InvoiceForm's own identical `onDirtyChange` exactly (same
   * dismissErrors()/dismissCurrentErrors() call site every editable
   * field already routes through on change — no new per-field wiring).
   * QuoteDraftPanel uses this to disable Issue quote the instant the
   * on-screen form diverges from what's persisted, so a user can never
   * issue a stale version while unsaved edits are still showing.
   */
  onDirtyChange?: () => void;
  /**
   * F1.2D.2 follow-up — reports this form's own save-in-flight state up
   * to QuoteDraftPanel, mirroring QuoteSendControl's own identical
   * reporting, so the two mutating operations on this Quote can be made
   * mutually exclusive at the UI level (see QuoteDraftPanel's own header
   * comment for the race this closes).
   */
  onPendingChange?: (pending: boolean) => void;
  /**
   * F1.2D.2A follow-up — fires whenever this form's own conflict state
   * (see the `conflict` state and its own extensive doc comment below)
   * changes, mirroring `onPendingChange`'s identical reporting pattern.
   * QuoteDraftPanel uses this to also disable Issue quote while a Save
   * conflict is unresolved — the user must explicitly reload the latest
   * version (discarding their own stale, unreviewed local edits) before
   * either Save or Issue can run again.
   */
  onConflictChange?: (conflict: boolean) => void;
  /**
   * F1.2D.2 follow-up — an externally-supplied disable, additive to this
   * form's own internal `pending`: QuoteDraftPanel sets this true while
   * an Issue-quote request is outstanding, so Save changes can't be
   * clicked mid-issuance. Optional and defaulted to false so every other
   * existing caller (new/page.tsx, duplicate/page.tsx, QuoteSentPanel)
   * is unaffected.
   */
  disabled?: boolean;
  /**
   * F1.2D.2B — a synchronous, shared mutual-exclusion claim between this
   * form's own Save and a sibling QuoteSendControl's Issue (only
   * QuoteDraftPanel passes these; every other caller leaves them
   * undefined and this form falls back to protecting only itself — see
   * `submitLockRef` below). `onPendingChange`/`disabled` already
   * coordinate the two once each side's own `useTransition` pending flag
   * has propagated up through an effect and back down as a prop — but
   * that path is never faster than a render, and a user's own next
   * click/Enter-press can land inside that same gap (independent review
   * §5). `onAcquireLock` is called synchronously, at the very top of the
   * handler, before anything else runs, and must return `false` without
   * side effects whenever the other side already holds it; `onReleaseLock`
   * must be called exactly once for every acquire that did not end in a
   * navigate-away success (see handleSubmit's own comment on why a
   * successful Save deliberately never releases it).
   */
  onAcquireLock?: (kind: "save" | "issue") => boolean;
  onReleaseLock?: () => void;
}) {
  const router = useRouter();
  const { showToast } = useToast();
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    onPendingChange?.(pending);
  }, [pending, onPendingChange]);

  // F1.2D.2D.1 independent review §2/§3 — reports this form's own Save
  // in flight to the dashboard navigation guard (a SEPARATE registry
  // from `isDirty` below — see useReportPendingState's own doc comment
  // for why a clean, already-saved Quote can still be mid-Issue, and why
  // that must never be confused with this component's own, unrelated,
  // dirty-field tracking).
  const { markPendingNow, markSettledNow } = useReportPendingState(pending);

  /**
   * F1.2D.2A follow-up — the fix for a confirmed defect in this
   * component's own prior "conflict" handling (independent review):
   * calling `router.refresh()` immediately on a revision conflict
   * re-fetches the page's own Server Component props — a fresh `action`
   * bound with the now-current `expectedUpdatedAt` — but does NOT reset
   * this already-mounted component's own local field state (React does
   * not re-run a mounted component's own `useState` initializers merely
   * because its props changed). A second, unmodified Save click would
   * therefore submit the user's own stale, unreviewed field values
   * against the FRESH token — which now matches — succeeding silently
   * and overwriting whatever the conflicting write actually persisted,
   * with the user never having seen it.
   *
   * The required invariant: a revision token used to submit a form must
   * remain associated with the exact persisted snapshot that form was
   * initialized from. A refreshed server token must never silently
   * authorize submission of stale local contents. This is enforced here
   * by never calling `router.refresh()` on conflict at all — the ONLY
   * way out of `conflict` is the explicit "Load latest version" action
   * below, which performs a genuine full document reload
   * (`window.location.reload()`), re-initializing the form's own local
   * state AND its revision token together, from the same single fresh
   * render — never one without the other.
   */
  const [conflict, setConflict] = useState(false);
  const reloadConfirmRef = useRef<ConfirmDialogHandle>(null);

  useEffect(() => {
    onConflictChange?.(conflict);
  }, [conflict, onConflictChange]);

  const [fieldErrors, setFieldErrors] = useState<QuoteFieldErrors>({});
  const [itemErrors, setItemErrors] = useState<QuoteItemErrors>({});

  const [targetType, setTargetType] = useState<"lead" | "client" | null>(defaultValues?.targetType ?? null);
  const [leadId, setLeadId] = useState(defaultValues?.leadId ?? "");
  const [clientId, setClientId] = useState(defaultValues?.clientId ?? "");
  // Forms Improvement Slice A2.3 — the exact same already-fetched Client
  // list, mapped onto SearchableSelect's own flat option shape. A single
  // trivial line — no separate helper file, matching this slice's own
  // "don't create a new relational-options abstraction merely for a
  // third similar file" instruction.
  const clientOptions = clients.map((client) => ({ value: client.id, label: client.label }));

  const [number, setNumber] = useState(defaultValues?.number ?? "");
  const [title, setTitle] = useState(defaultValues?.title ?? "");
  const [issueDate, setIssueDate] = useState(defaultValues?.issueDate ?? "");
  const [validUntil, setValidUntil] = useState(defaultValues?.validUntil ?? "");
  const [currency, setCurrency] = useState(defaultValues?.currency ?? currencyOptions[0] ?? "USD");
  const [notes, setNotes] = useState(defaultValues?.notes ?? "");
  const [discountType, setDiscountType] = useState<"NONE" | "PERCENTAGE" | "FIXED">(
    defaultValues?.discountType ?? "NONE",
  );
  const [discountValue, setDiscountValue] = useState(defaultValues?.discountValue ?? "");
  const [taxRatePercent, setTaxRatePercent] = useState(defaultValues?.taxRatePercent ?? "");
  const [taxLabel, setTaxLabel] = useState<"TAX" | "VAT" | "GST">(defaultValues?.taxLabel ?? "TAX");
  const [items, setItems] = useState<InvoiceLineItemFormValue[]>(
    defaultValues?.items && defaultValues.items.length > 0 ? defaultValues.items : [BLANK_LINE_ITEM],
  );

  function dismissErrors() {
    setFieldErrors({});
    setItemErrors({});
    onDirtyChange?.();
  }

  function handleTargetTypeChange(next: "lead" | "client") {
    setTargetType(next);
    // Clearing the inactive side immediately means the submitted input
    // below can never carry a stale, no-longer-visible id from the other
    // selector — this is a UX safeguard only; resolveQuoteTarget() is the
    // real, server-side authority regardless.
    if (next === "lead") {
      setClientId("");
    } else {
      setLeadId("");
    }
    dismissErrors();
  }

  function updateItem(index: number, next: InvoiceLineItemFormValue) {
    setItems((current) => current.map((item, i) => (i === index ? next : item)));
    dismissErrors();
  }
  function addItem() {
    setItems((current) => [...current, { ...BLANK_LINE_ITEM }]);
    dismissErrors();
  }
  function removeItem(index: number) {
    setItems((current) => (current.length > 1 ? current.filter((_, i) => i !== index) : current));
    dismissErrors();
  }
  function moveItem(index: number, direction: -1 | 1) {
    setItems((current) => {
      const target = index + direction;
      if (target < 0 || target >= current.length) return current;
      const next = [...current];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
    dismissErrors();
  }

  // Preview only — calculateQuoteTotals is the exact same pure function
  // the server calls; the server's own recomputed result is always what
  // actually gets persisted and is never trusted to match this preview.
  const preview = calculateQuoteTotals({
    subtotalSource: { mode: "lineItems", lineItems: items },
    discount: discountType === "NONE" ? { type: "NONE" } : { type: discountType, value: discountValue },
    taxRatePercent: taxRatePercent === "" ? null : taxRatePercent,
  });
  const previewText = preview.ok ? formatInvoiceCurrencyAmount(preview.total, currency) : null;

  // Forms Improvement Slice B2 — the document preview panel's own data,
  // built exclusively through buildQuotePreviewTotals() (itself a thin
  // re-export of Invoice's own buildInvoicePreviewTotals() — see that
  // module's header comment). No value here is computed a second time by
  // hand, and this is entirely separate local state from nothing — it is
  // derived directly from the exact same `items`/`discountType`/
  // `discountValue`/`taxRatePercent`/`currency`/`taxLabel` state above on
  // every render, with no new state and no effect.
  const previewResult = buildQuotePreviewTotals({
    subtotalSource: { mode: "lineItems", lineItems: items },
    discount: discountType === "NONE" ? { type: "NONE" } : { type: discountType, value: discountValue },
    taxRatePercent: taxRatePercent === "" ? null : taxRatePercent,
    currency,
    taxLabel,
  });
  const selectedLead = targetType === "lead" ? leads.find((lead) => lead.id === leadId) : undefined;
  const selectedClient = targetType === "client" ? clients.find((client) => client.id === clientId) : undefined;
  const targetTypeLabel: "Lead" | "Client" | null = targetType === "lead" ? "Lead" : targetType === "client" ? "Client" : null;
  const targetName = selectedLead?.name ?? selectedClient?.name ?? null;
  // Forms Improvement Slice B2 hydration correction — formatDateOnlyForDisplay()'s
  // `locale` defaults to the runtime's own default locale, which the
  // server process and the visiting browser can — and in Production,
  // did, for Invoice's own identical call sites — resolve differently,
  // producing a genuine SSR/hydration text mismatch (React #418) for
  // these two display-only strings. Same already-fixed defect class as
  // InvoiceForm's own "Invoice Live Preview V1 hydration correction"
  // comment; "en-US" is pinned explicitly here for the same reason.
  // Display-only: never affects parseDateOnly()/formatDateOnly()'s own
  // UTC date-only semantics, the persisted value, or the submitted
  // QuoteWritableInput.
  const issueDateDisplay = (() => {
    const parsed = parseDateOnly(issueDate);
    return parsed.ok ? formatDateOnlyForDisplay(parsed.date, "en-US") : null;
  })();
  const validUntilDisplay = (() => {
    const parsed = parseDateOnly(validUntil);
    return parsed.ok ? formatDateOnlyForDisplay(parsed.date, "en-US") : null;
  })();

  // Forms Improvement Slice C1a — semantic dirty detection, mirroring
  // InvoiceForm's own identical approach. Captured once at mount as the
  // baseline (useState's own lazy initializer) — including the mount
  // QuoteSentPanel performs once "Edit quote" is confirmed (that fresh
  // QuoteForm instance's own first render IS its own clean baseline, no
  // special-case code needed) and the remount a template application
  // triggers (via the caller's own `key={appliedTemplateId ?? "blank"}`).
  // Compared every render against the same snapshot shape built from
  // current state.
  const currentDirtySnapshot = buildQuoteDirtySnapshot({
    targetType,
    leadId,
    clientId,
    number,
    title,
    issueDate,
    validUntil,
    currency,
    items,
    discountType,
    discountValue,
    taxRatePercent,
    taxLabel,
    notes,
  });
  const [initialDirtySnapshot] = useState(() => currentDirtySnapshot);
  const isDirty = !deepEqual(currentDirtySnapshot, initialDirtySnapshot);
  const unsavedChangesScope = useUnsavedChangesScope();
  useReportDirtyState(isDirty);

  // F1.2D.2B — a plain ref, not state: must take effect synchronously,
  // inside the very first handleSubmit call, before React has any
  // opportunity to re-render with `pending` true. `pending` itself (from
  // useTransition) only ever reflects that re-render, one commit after
  // the fact — relying on it alone to block a second, near-simultaneous
  // Enter-press or click would leave exactly the gap independent review
  // §5 describes. Always present (unlike `onAcquireLock`/`onReleaseLock`
  // below) so this form protects itself even when no sibling Issue
  // control exists to coordinate with (QuoteSentPanel's own standalone
  // usage, new/page.tsx, duplicate/page.tsx).
  const submitLockRef = useRef(false);

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    // F1.2D.2A/F1.2D.2B — both guards are load-bearing, not merely
    // defense-in-depth: a <form>'s own implicit submission (pressing
    // Enter inside a text input) invokes this handler directly,
    // independent of the Submit button's own `disabled` attribute and
    // independent of the fieldset `disabled` driven by `pending` below
    // (same one-render-late problem). Once a conflict is unresolved, or
    // this exact request is already outstanding, no submission path —
    // click or keyboard — may proceed.
    if (conflict || submitLockRef.current) return;
    // Cross-component half of the same synchronous claim — see this
    // prop's own doc comment. Checked before touching any local state,
    // so a click that loses the race leaves nothing to undo.
    if (onAcquireLock && !onAcquireLock("save")) return;
    submitLockRef.current = true;
    dismissErrors();

    if (!targetType) {
      setFieldErrors({ target: "Select a lead or a client." });
      submitLockRef.current = false;
      onReleaseLock?.();
      return;
    }

    const input: QuoteWritableInput = {
      number,
      title: title || undefined,
      leadId: targetType === "lead" ? leadId : undefined,
      clientId: targetType === "client" ? clientId : undefined,
      issueDate,
      validUntil: validUntil || undefined,
      currency,
      notes: notes || undefined,
      discountType,
      discountValue: discountType === "NONE" ? undefined : discountValue,
      taxRatePercent: taxRatePercent || undefined,
      taxLabel,
      items,
    };

    // F1.2D.2D.1 independent review §3 — marked synchronously, in the
    // same synchronous block that is about to call `startTransition`
    // (guaranteed, from here, to actually flip `pending` true on React's
    // very next render) — never any earlier, validation-bail-out-prone
    // point in this handler: see useReportPendingState's own doc
    // comment for why an optimistic mark must always be followed by a
    // real `pending` transition, so the reactive effect it owns can
    // reconcile it, rather than risking a permanently-stuck block.
    markPendingNow();
    startTransition(async () => {
      let result: CreateQuoteResult | UpdateQuoteResult;
      try {
        result = await action(input);
      } catch {
        // F1.2D.2C — the Server Action itself rejected or threw (network
        // loss, an aborted request, an unexpected exception) instead of
        // ever resolving with a controlled {ok, reason} result —
        // confirmed by reproduction to otherwise propagate uncaught out
        // of this transition and trip the nearest route error boundary,
        // discarding every unsaved field in the process. The ACTUAL
        // server-side outcome is genuinely unknown from here: this
        // mutation may have committed, or may never have reached the
        // server at all. Never assumed to be a failure, and never
        // retried automatically — both locks are released so the user
        // can decide for themselves, and the EXISTING, already-proven
        // revision guard (the `conflict` branch below) is what keeps a
        // real retry safe either way: if this attempt actually
        // committed, a retry's now-stale token is correctly rejected as
        // a conflict with its own already-safe recovery path; if it
        // never reached the server, a retry is an entirely ordinary
        // Save. Every field value stays exactly as the user left it.
        submitLockRef.current = false;
        onReleaseLock?.();
        // F1.2D.2D.1 independent review (post-§3 correction) — released
        // synchronously, in the exact same place submitLockRef itself
        // is released: see useReportPendingState's own doc comment for
        // why `pending` itself cannot be trusted to have already
        // reflected this by the time this line runs.
        markSettledNow();
        showToast(
          "We couldn't confirm whether your changes were saved. Check the latest version before trying again.",
          "error",
        );
        return;
      }
      if (result.ok) {
        // Forms Improvement Slice C1a — an explicit, narrow safety net:
        // real client-side App Router transitions never fire
        // `beforeunload` in the first place (this slice's own readiness
        // audit, §C/§P), so this isn't strictly required for correctness
        // today, but clearing it here deterministically tears down any
        // active beforeunload listener the instant a save is known to
        // have actually succeeded — never merely because submit was
        // clicked or the transition started (see the validation/rate-
        // limit/etc. branches below, none of which touch this).
        unsavedChangesScope?.setIsDirty(false);
        // F1.2D.2B — deliberately never releases submitLockRef/
        // onReleaseLock on this path: this component is navigating away
        // (router.push below) and must never again become editable on
        // the outgoing page in the gap between this resolving and that
        // navigation actually landing (independent review §3's own
        // explicit requirement). Every other branch below is a genuine
        // stay-on-this-page outcome and releases both.
        router.push(withToast("/quotes", successToast));
        return;
      }
      submitLockRef.current = false;
      onReleaseLock?.();
      // F1.2D.2D.1 independent review (post-§3 correction) — see the
      // catch branch above's identical comment.
      markSettledNow();
      switch (result.reason) {
        case "validation":
          setFieldErrors(result.fieldErrors);
          setItemErrors(result.itemErrors ?? {});
          return;
        case "invalid_target":
          setFieldErrors({ target: "Select a valid lead or client." });
          return;
        case "duplicate_quote_number":
          setFieldErrors({ number: "A quote with this number already exists." });
          return;
        case "rate_limited":
          showToast(RATE_LIMIT_MESSAGE, "error");
          return;
        case "not_found":
          showToast("This quote could not be found — it may have been removed.", "error");
          router.refresh();
          return;
        case "immutable":
          showToast("This quote can no longer be edited in its current state. Refresh and try again.", "error");
          router.refresh();
          return;
        case "conflict":
          // F1.2D.2A follow-up — deliberately no router.refresh() here;
          // see the `conflict` state's own doc comment above for why an
          // automatic refresh at this exact point is the defect this
          // fix closes. The user's own unsaved edits stay exactly as
          // typed, Save and Issue are both now blocked, and the
          // persistent banner below is the only way forward.
          setConflict(true);
          showToast("This quote has changed since you opened it. Review the latest version before continuing.", "error");
          return;
        default:
          showToast(GENERIC_ERROR, "error");
      }
    });
  }

  /**
   * F1.2D.2A follow-up — the explicit, user-initiated way out of
   * `conflict`. A genuine full document reload (never `router.refresh()`
   * or `router.replace()`, neither of which remounts this already-
   * mounted component or re-runs its own `useState` initializers) is
   * what guarantees the fresh form values and the fresh revision token
   * are initialized together, from the one same server render, with
   * nothing left over from the stale mount. Warns first when the form is
   * currently dirty, since this necessarily discards those unsaved
   * edits — never silently.
   */
  function loadLatestVersion() {
    if (isDirty) {
      reloadConfirmRef.current?.open();
      return;
    }
    window.location.reload();
  }

  // F1.2D.2B — every editable control below is wrapped in a single
  // native <fieldset disabled={locked}>, which the HTML disabling
  // algorithm cascades through automatically to every native form
  // control it contains, at any nesting depth (including each
  // InvoiceLineItemRow's own already-existing inner <fieldset>, and the
  // SearchableSelect/CurrencySelect/Select/Input/Textarea primitives,
  // every one of which renders a native input/select/textarea/button at
  // its root) — with no change needed to any of those shared components.
  // `pending` (this form's own Save in flight) and `conflict` close the
  // gaps independent review §3 and §6 describe; `externalDisabled`
  // (QuoteDraftPanel's own `issuePending`) is what keeps this form inert
  // for the whole duration of a sibling Issue request, not merely its
  // own Submit button (§4's "no temporary unlock of the outgoing Draft
  // form" applies to every field, not only Submit). The conflict banner
  // and its own "Load latest version" action are rendered OUTSIDE this
  // fieldset deliberately — see §6's own explicit requirement not to
  // disable conflict-recovery controls through a parent fieldset.
  const locked = pending || externalDisabled || conflict;

  return (
    // Forms Improvement Slice B2 — mirrors InvoiceForm's own identical
    // two-column live-preview layout exactly (grid-cols-1 base so the
    // column has an explicit minmax(0px, 1fr) track below `lg:`, the
    // same mobile-overflow safeguard InvoiceForm's own header comment
    // documents): form left, preview right, sticky on desktop, preview
    // stacks below the form on narrower viewports.
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2 lg:items-start">
      <form onSubmit={handleSubmit} className="space-y-6">
        <fieldset disabled={locked} className="min-w-0 space-y-6">
        <fieldset className="space-y-3" aria-describedby={fieldErrors.target ? "target-error" : undefined}>
          <legend className="text-text-secondary block text-sm font-medium">
            Quote for<span className="text-danger ml-0.5" aria-hidden="true">*</span>
          </legend>
          <div className="flex gap-4">
            <label className="text-text-secondary flex items-center gap-2 text-sm">
              <input
                type="radio"
                name="target-type"
                checked={targetType === "lead"}
                onChange={() => handleTargetTypeChange("lead")}
                className="focus-visible:ring-focus-ring focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2"
              />
              Lead
            </label>
            <label className="text-text-secondary flex items-center gap-2 text-sm">
              <input
                type="radio"
                name="target-type"
                checked={targetType === "client"}
                onChange={() => handleTargetTypeChange("client")}
                className="focus-visible:ring-focus-ring focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2"
              />
              Client
            </label>
          </div>

          {targetType === "lead" && (
            <>
              {/* Real, associated label (not just aria-label) — sr-only
                  since the radio group above already reads "Quote for: Lead"
                  visually; also gives this control an accessible name that
                  doesn't collide with the "Lead" radio's own name the way a
                  bare aria-label="Lead" would (both would otherwise share
                  the exact same accessible name). */}
              <label htmlFor="target-lead-select" className="sr-only">
                Select lead
              </label>
              <Select
                id="target-lead-select"
                value={leadId}
                onChange={(event) => {
                  setLeadId(event.target.value);
                  dismissErrors();
                }}
                required
                aria-invalid={!!fieldErrors.target}
              >
                <option value="" disabled>
                  Select a lead
                </option>
                {leads.map((lead) => (
                  <option key={lead.id} value={lead.id}>
                    {lead.label}
                  </option>
                ))}
              </Select>
            </>
          )}
          {targetType === "client" && (
            <>
              <label htmlFor="target-client-select" className="sr-only">
                Select client
              </label>
              <SearchableSelect
                id="target-client-select"
                value={clientId}
                onChange={(next) => {
                  setClientId(next);
                  dismissErrors();
                }}
                options={clientOptions}
                required
                placeholder="Search clients…"
                emptyMessage="No matching clients"
                aria-invalid={!!fieldErrors.target}
              />
            </>
          )}
          {fieldErrors.target && (
            <FormErrorMessage id="target-error" className="text-sm">
              {fieldErrors.target}
            </FormErrorMessage>
          )}
        </fieldset>

        <FormField label="Quote number" htmlFor="number" required error={fieldErrors.number}>
          <Input
            id="number"
            value={number}
            onChange={(event) => {
              setNumber(event.target.value);
              dismissErrors();
            }}
            required
            aria-invalid={!!fieldErrors.number}
            aria-describedby={fieldErrors.number ? "number-error" : undefined}
          />
        </FormField>

        <FormField label="Title" htmlFor="title" error={fieldErrors.title}>
          <Input
            id="title"
            value={title}
            onChange={(event) => {
              setTitle(event.target.value);
              dismissErrors();
            }}
            aria-invalid={!!fieldErrors.title}
            aria-describedby={fieldErrors.title ? "title-error" : undefined}
          />
        </FormField>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <FormField label="Issue date" htmlFor="issueDate" required error={fieldErrors.issueDate}>
            <Input
              id="issueDate"
              type="date"
              value={issueDate}
              onChange={(event) => {
                setIssueDate(event.target.value);
                dismissErrors();
              }}
              required
              aria-invalid={!!fieldErrors.issueDate}
              aria-describedby={fieldErrors.issueDate ? "issueDate-error" : undefined}
            />
          </FormField>

          <FormField
            label="Valid until"
            htmlFor="validUntil"
            error={fieldErrors.validUntil}
            description="After this date, an unaccepted quote is automatically marked Expired."
          >
            <Input
              id="validUntil"
              type="date"
              value={validUntil}
              onChange={(event) => {
                setValidUntil(event.target.value);
                dismissErrors();
              }}
              aria-invalid={!!fieldErrors.validUntil}
              aria-describedby={describedByIds("validUntil-description", fieldErrors.validUntil && "validUntil-error")}
            />
          </FormField>
        </div>

        <FormField label="Currency" htmlFor="currency" required error={fieldErrors.currency}>
          <CurrencySelect
            id="currency"
            value={currency}
            onChange={(next) => {
              setCurrency(next);
              dismissErrors();
            }}
            supportedCurrencies={currencyOptions}
            required
            aria-invalid={!!fieldErrors.currency}
            aria-describedby={fieldErrors.currency ? "currency-error" : undefined}
          />
          {currencyFallbackNotice && <p className="text-warning mt-1 text-sm">{currencyFallbackNotice}</p>}
        </FormField>

        <div>
          <FormLabel htmlFor="items-list">Line items</FormLabel>
          {fieldErrors.items && (
            <FormErrorMessage id="items-error" className="mt-1 text-sm">
              {fieldErrors.items}
            </FormErrorMessage>
          )}
          <div id="items-list" className="mt-2 space-y-3">
            {items.map((item, index) => (
              <InvoiceLineItemRow
                key={index}
                index={index}
                value={item}
                errors={itemErrors[index]}
                onChange={(next) => updateItem(index, next)}
                onRemove={() => removeItem(index)}
                onMoveUp={() => moveItem(index, -1)}
                onMoveDown={() => moveItem(index, 1)}
                canMoveUp={index > 0}
                canMoveDown={index < items.length - 1}
              />
            ))}
          </div>
          <Button type="button" onClick={addItem} variant="secondary" className="mt-3">
            Add line
          </Button>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <FormField label="Discount type" htmlFor="discountType" error={fieldErrors.discountType}>
            <Select
              id="discountType"
              value={discountType}
              onChange={(event) => {
                setDiscountType(event.target.value as "NONE" | "PERCENTAGE" | "FIXED");
                dismissErrors();
              }}
              aria-invalid={!!fieldErrors.discountType}
              aria-describedby={fieldErrors.discountType ? "discountType-error" : undefined}
            >
              {INVOICE_DISCOUNT_TYPES.map((option) => (
                <option key={option} value={option}>
                  {option === "NONE" ? "No discount" : option === "PERCENTAGE" ? "Percentage" : "Fixed amount"}
                </option>
              ))}
            </Select>
          </FormField>

          {discountType !== "NONE" && (
            <FormField
              label={discountType === "PERCENTAGE" ? "Discount (%)" : "Discount amount"}
              htmlFor="discountValue"
              required
              error={fieldErrors.discountValue}
            >
              <Input
                id="discountValue"
                value={discountValue}
                onChange={(event) => {
                  setDiscountValue(event.target.value);
                  dismissErrors();
                }}
                required
                aria-invalid={!!fieldErrors.discountValue}
                aria-describedby={fieldErrors.discountValue ? "discountValue-error" : undefined}
              />
            </FormField>
          )}
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <FormField label="Tax rate (%)" htmlFor="taxRatePercent" error={fieldErrors.taxRatePercent}>
            <Input
              id="taxRatePercent"
              value={taxRatePercent}
              onChange={(event) => {
                setTaxRatePercent(event.target.value);
                dismissErrors();
              }}
              aria-invalid={!!fieldErrors.taxRatePercent}
              aria-describedby={fieldErrors.taxRatePercent ? "taxRatePercent-error" : undefined}
            />
          </FormField>

          <FormField label="Tax label" htmlFor="taxLabel" error={fieldErrors.taxLabel}>
            <Select
              id="taxLabel"
              value={taxLabel}
              onChange={(event) => {
                setTaxLabel(event.target.value as "TAX" | "VAT" | "GST");
                dismissErrors();
              }}
              aria-invalid={!!fieldErrors.taxLabel}
              aria-describedby={fieldErrors.taxLabel ? "taxLabel-error" : undefined}
            >
              {INVOICE_TAX_LABELS.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </Select>
          </FormField>
        </div>

        <div aria-live="polite" className="border-border-default bg-surface-muted rounded-md border px-4 py-3 text-sm">
          {previewText ? (
            <span className="text-text-primary font-medium">Total: {previewText}</span>
          ) : (
            <span className="text-text-muted">Enter valid line items to see a total preview.</span>
          )}
          <p className="text-text-muted mt-1 text-xs">
            This is a live preview only — the saved total is always recalculated on the server.
          </p>
        </div>

        <FormField label="Notes" htmlFor="notes" error={fieldErrors.notes}>
          <Textarea
            id="notes"
            rows={3}
            value={notes}
            onChange={(event) => {
              setNotes(event.target.value);
              dismissErrors();
            }}
            aria-invalid={!!fieldErrors.notes}
            aria-describedby={fieldErrors.notes ? "notes-error" : undefined}
          />
        </FormField>
        </fieldset>

        {/*
         * F1.2D.2A follow-up — a persistent, accessible conflict banner
         * (role="alert", matching this codebase's own established
         * danger-banner convention, e.g. import-wizard.tsx) rather than
         * a transient toast alone: the user must be able to see this
         * message is still in effect at any point while deciding what
         * to do next, not just at the instant the conflict occurred.
         */}
        {conflict && (
          <div className="border-danger bg-danger-subtle text-danger rounded-md border px-4 py-3 text-sm" role="alert">
            <p>This quote was changed by someone else. Your unsaved changes are still here. Review the latest version before continuing.</p>
            <Button type="button" variant="secondary" className="mt-3" onClick={loadLatestVersion}>
              Load latest version
            </Button>
          </div>
        )}

        {/*
          Mobile Improvement Slice C — mobile-only sticky primary action.
          See invoice-form.tsx's own identical comment for the full
          rationale; this is the exact same byte-identical class string,
          applied locally here (no shared component extraction).
        */}
        <div className="border-border-default bg-surface sticky bottom-4 z-10 mt-4 flex gap-3 rounded-lg border p-4 shadow-lg md:static md:z-auto md:mt-0 md:rounded-none md:border-0 md:bg-transparent md:p-0 md:pt-2 md:shadow-none">
          <Button type="submit" loading={pending} disabled={pending || externalDisabled || conflict}>
            {pending ? pendingLabel : submitLabel}
          </Button>
        </div>
      </form>

      <ConfirmDialog
        ref={reloadConfirmRef}
        title="Discard unsaved changes?"
        description="Loading the latest version will discard the changes you've typed here. This cannot be undone."
        confirmLabel="Discard and load latest"
        destructive
        onConfirm={() => window.location.reload()}
      />

      <div className="lg:sticky lg:top-6">
        <QuotePreview
          quoteNumber={number}
          issuerDisplayName={companyDisplayName ?? ""}
          title={title.trim() ? title : null}
          targetTypeLabel={targetTypeLabel}
          targetName={targetName}
          currency={currency}
          issueDateDisplay={issueDateDisplay}
          validUntilDisplay={validUntilDisplay}
          lineItems={previewResult.ok ? previewResult.lineItems : []}
          result={previewResult}
          notes={notes.trim() ? notes : null}
        />
      </div>
    </div>
  );
}
