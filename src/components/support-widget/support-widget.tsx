"use client";

import { useActionState, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ChangeEvent } from "react";
import Link from "next/link";
import { submitSupportMessageAction, type SupportMessageSubmissionState } from "@/lib/support-widget/actions";
import {
  SUPPORT_ISSUE_TYPES,
  SUPPORT_ISSUE_TYPE_LABELS,
  SUPPORT_MESSAGE_MAX_LENGTH,
  SUPPORT_MESSAGE_MIN_LENGTH,
  SUPPORT_EMAIL_MAX_LENGTH,
} from "@/lib/support-widget/validation";
import { DialogTitle, DialogDescription } from "@/components/ui/dialog-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select } from "@/components/ui/select";
import { FormLabel, describedByIds, FormErrorMessage } from "@/components/ui/form-field";
import { SupportIcon, CloseIcon } from "@/components/ui/icons";
import { panelPlacement, type Offset, type PanelPlacement, type Viewport } from "@/components/ui/floating-panel-position";

const INITIAL_STATE: SupportMessageSubmissionState = { error: null };

/**
 * Pre-Auth Support Widget V1, Slice C. The form itself — kept as its own
 * component (not inlined in SupportWidget below) specifically so it can
 * be remounted fresh via `key` every time the dialog opens (see
 * SupportWidget's own `resetKey`), without needing a bespoke "reset"
 * API on useActionState, which doesn't offer one. A fresh mount means a
 * fresh `useActionState` call with its own real initial state — no
 * stale success/error/field-error carried over from a previous open.
 *
 * Field conventions (labels, manual role="alert" error paragraphs)
 * deliberately match LoginForm/SignupForm's own existing pattern on
 * this exact page, not FormField's richer wrapper — visual/structural
 * consistency with the two forms this widget's dialog sits alongside.
 */
function SupportWidgetForm({ onClose }: { onClose: () => void }) {
  const [state, formAction, pending] = useActionState(submitSupportMessageAction, INITIAL_STATE);
  const emailId = useId();
  const issueTypeId = useId();
  const messageId = useId();
  const messageDescriptionId = `${messageId}-description`;

  // Controlled, not uncontrolled: React's own <form action={fn}> handling
  // resets uncontrolled fields once the action settles — on success AND
  // on failure — which would otherwise silently violate "preserve the
  // entered form data and allow retry" on every rejected submission
  // (confirmed by direct reproduction before this fix: a validation
  // failure or a NOT_CONFIGURED failure both cleared every field).
  // Owning each value in React state, independent of the action's own
  // lifecycle, is what actually keeps it intact across a failed submit.
  const [email, setEmail] = useState("");
  const [issueType, setIssueType] = useState("");
  const [message, setMessage] = useState("");

  if (state.success) {
    return (
      <div className="text-center">
        <p role="status" className="text-sm text-text-primary">
          Your message has been sent. We&rsquo;ll reply to your email.
        </p>
        <Button type="button" variant="secondary" className="mt-6 w-full" onClick={onClose}>
          Close
        </Button>
      </div>
    );
  }

  return (
    <form action={formAction} className="space-y-4">
      <div>
        <FormLabel htmlFor={emailId} required>
          Email address
        </FormLabel>
        <Input
          id={emailId}
          name="email"
          type="email"
          autoComplete="email"
          inputMode="email"
          required
          maxLength={SUPPORT_EMAIL_MAX_LENGTH}
          value={email}
          onChange={(event: ChangeEvent<HTMLInputElement>) => setEmail(event.target.value)}
          aria-invalid={Boolean(state.fieldErrors?.email)}
          aria-describedby={describedByIds(state.fieldErrors?.email ? `${emailId}-error` : null)}
        />
        {state.fieldErrors?.email && (
          <FormErrorMessage id={`${emailId}-error`} className="mt-1 text-sm">
            {state.fieldErrors.email}
          </FormErrorMessage>
        )}
      </div>

      <div>
        <FormLabel htmlFor={issueTypeId} required>
          Issue type
        </FormLabel>
        <Select
          id={issueTypeId}
          name="issueType"
          required
          value={issueType}
          onChange={(event: ChangeEvent<HTMLSelectElement>) => setIssueType(event.target.value)}
          aria-invalid={Boolean(state.fieldErrors?.issueType)}
          aria-describedby={describedByIds(state.fieldErrors?.issueType ? `${issueTypeId}-error` : null)}
        >
          <option value="" disabled>
            Select an issue&hellip;
          </option>
          {SUPPORT_ISSUE_TYPES.map((value) => (
            <option key={value} value={value}>
              {SUPPORT_ISSUE_TYPE_LABELS[value]}
            </option>
          ))}
        </Select>
        {state.fieldErrors?.issueType && (
          <FormErrorMessage id={`${issueTypeId}-error`} className="mt-1 text-sm">
            {state.fieldErrors.issueType}
          </FormErrorMessage>
        )}
      </div>

      <div>
        <FormLabel htmlFor={messageId} required>
          Message
        </FormLabel>
        <Textarea
          id={messageId}
          name="message"
          required
          rows={4}
          minLength={SUPPORT_MESSAGE_MIN_LENGTH}
          maxLength={SUPPORT_MESSAGE_MAX_LENGTH}
          value={message}
          onChange={(event: ChangeEvent<HTMLTextAreaElement>) => setMessage(event.target.value)}
          aria-invalid={Boolean(state.fieldErrors?.message)}
          aria-describedby={describedByIds(messageDescriptionId, state.fieldErrors?.message ? `${messageId}-error` : null)}
        />
        <p id={messageDescriptionId} className="text-text-muted mt-1 text-xs">
          Please describe your issue in {SUPPORT_MESSAGE_MIN_LENGTH}&ndash;{SUPPORT_MESSAGE_MAX_LENGTH} characters.
        </p>
        {state.fieldErrors?.message && (
          <FormErrorMessage id={`${messageId}-error`} className="mt-1 text-sm">
            {state.fieldErrors.message}
          </FormErrorMessage>
        )}
      </div>

      {/*
        Honeypot — matches Slice B's exact Server Action contract
        (formData.get("honeypot"); src/lib/support-widget/actions.ts).
        Visually hidden off-screen (never display:none/visibility:hidden,
        a pattern some bots specifically detect and skip) and removed
        from both tab order and the accessibility tree, so no real
        visitor using a keyboard or screen reader ever encounters it.
      */}
      <div aria-hidden="true" className="absolute top-auto left-[-9999px] h-0 w-0 overflow-hidden">
        <label htmlFor="support-widget-honeypot">Leave this field blank</label>
        <input id="support-widget-honeypot" name="honeypot" type="text" tabIndex={-1} autoComplete="off" />
      </div>

      <p className="text-text-muted text-xs">
        Please don&rsquo;t include passwords, verification codes, or other sensitive information.
      </p>

      {state.error && (
        <FormErrorMessage className="text-sm">
          {state.error}
        </FormErrorMessage>
      )}

      <Button type="submit" loading={pending} className="w-full">
        {pending ? "Sending…" : "Send message"}
      </Button>

      <p className="text-text-muted text-center text-xs">
        We&rsquo;ll reply to the email address you provide. See our{" "}
        <Link href="/privacy" className="text-text-secondary hover:text-text-primary underline">
          Privacy Policy
        </Link>
        .
      </p>
    </form>
  );
}

// h-14 w-14 below is this trigger's real rendered size (56px) — passed
// explicitly to panelPlacement/readOffset-based math below, since that
// module's own default (48px) is the *other* caller's (FeedbackWidget)
// button size, not this one.
const TRIGGER_SIZE = 56;

function readViewport(): Viewport {
  return { width: window.innerWidth, height: window.innerHeight };
}

function readOffset(element: HTMLElement): Offset {
  const rect = element.getBoundingClientRect();
  return { right: window.innerWidth - rect.right, bottom: window.innerHeight - rect.bottom };
}

/**
 * Pre-Auth Support Widget V1, Slice C, revised. Self-contained: owns the
 * floating trigger and its anchored panel together, so mounting one
 * `<SupportWidget />` is the entire integration surface — see
 * auth-shell.tsx's own `showSupportWidget` prop, its only caller.
 *
 * This is asynchronous email support, never live chat: no online/
 * offline indicator, no unread badge, no message history, no
 * real-time connection of any kind — a single form, one submission,
 * one confirmation.
 *
 * The panel opens anchored next to the trigger (never a centered,
 * page-darkening modal), using the exact same pure placement logic the
 * authenticated Staff Feedback Widget already uses and already proved —
 * see @/components/ui/floating-panel-position's own doc comment. This
 * trigger isn't draggable, so only `panelPlacement` (and `clampOffset`,
 * transitively) are needed here, not the drag/keyboard-move exports
 * that module also has for that other, draggable caller.
 *
 * Deliberately NOT the native `<dialog>`/DialogShell this widget used
 * before: a non-modal anchored panel must never trap focus or darken
 * the page, both of which `showModal()` does unconditionally. Escape
 * and focus-return-to-trigger (which the browser previously provided
 * for free) are reimplemented explicitly below, the same way
 * FeedbackWidget already reimplements them for its own non-modal panel.
 */
export function SupportWidget({
  hideOnNarrowViewport = false,
  fallbackFocusSelector,
}: { hideOnNarrowViewport?: boolean; fallbackFocusSelector?: string } = {}) {
  const [open, setOpen] = useState(false);
  const [hasOpened, setHasOpened] = useState(false);
  // Incremented each time the panel opens, and passed as SupportWidgetForm's
  // own `key` below — forces a fresh mount (and therefore a fresh
  // useActionState call, with no stale success/error/field-error from a
  // previous open) every time, since useActionState itself exposes no
  // imperative "reset" of its own. This widget deliberately does NOT
  // preserve typed text across a close/reopen cycle (unlike
  // FeedbackWidget) — only within one open session, across a failed
  // submission — so a remount on every open is the intended behavior,
  // not merely incidental.
  const [resetKey, setResetKey] = useState(0);
  const [placement, setPlacement] = useState<PanelPlacement>({ mode: "sheet" });

  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const titleId = useId();
  const descriptionId = useId();
  const panelId = useId();

  const close = useCallback(() => setOpen(false), []);

  const recomputePlacement = useCallback(() => {
    if (!triggerRef.current) return;
    setPlacement(panelPlacement(readOffset(triggerRef.current), readViewport(), TRIGGER_SIZE));
  }, []);

  // Keeps the open panel correctly placed if the window resizes or
  // rotates while it's open. The trigger itself is fixed (never
  // dragged), so this never needs to react to a position change the
  // way FeedbackWidget's own identical effect does — only to the
  // viewport itself changing.
  useLayoutEffect(() => {
    if (!open) return;
    recomputePlacement();
    window.addEventListener("resize", recomputePlacement);
    return () => window.removeEventListener("resize", recomputePlacement);
  }, [open, recomputePlacement]);

  // On open, move focus to the panel's first focusable element in DOM
  // order — confirmed by direct testing to be the Close button (it sits
  // before the form, in the header), not the first form field. This
  // matches what the native dialog's own autofocus-the-first-focusable-
  // element behavior would equally have done before this change, given
  // the identical header-then-form DOM order — not a regression, just
  // made explicit now that it's no longer the browser's own decision.
  // On close, return focus to the trigger — the same guarantee the
  // native dialog's own `.close()` previously gave for free.
  //
  // hideOnNarrowViewport edge case: the panel can only be open while the
  // trigger is `max-sm:hidden` by resizing narrow *after* opening at a
  // wider width (the trigger is unclickable at narrow width on /signup,
  // so that's the only way in) — confirmed by direct testing. In that one
  // case the trigger can't accept focus at all, so calling `.focus()` on
  // it would be a no-op. `fallbackFocusSelector` (an opt-in, plain CSS
  // selector — a ref can't cross the Server/Client boundary from a page
  // like signup/page.tsx) names a page-owned, always-visible, already-
  // focusable element to use instead; callers that don't pass it (every
  // consumer except /signup) keep today's behavior, landing on <body> if
  // this edge case were ever reached with hideOnNarrowViewport true and
  // no fallback supplied — a safe, non-trapping rest state, just not the
  // preferred one.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) {
      panelRef.current?.querySelector<HTMLElement>("input, select, textarea, button")?.focus();
    } else if (wasOpen.current) {
      const trigger = triggerRef.current;
      if (trigger && getComputedStyle(trigger).display !== "none") {
        trigger.focus();
      } else if (fallbackFocusSelector) {
        document.querySelector<HTMLElement>(fallbackFocusSelector)?.focus();
      }
    }
    wasOpen.current = open;
  }, [open, fallbackFocusSelector]);

  // Escape and outside-click both close the panel. A document-level
  // listener (rather than per-element handlers) is deliberate: this is
  // a non-modal panel, so focus is never trapped inside it, and a
  // reasonable Tab sequence can land focus somewhere else on this short
  // page entirely — Escape must still close it from there.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      close();
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      close();
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open, close]);

  const toggle = () => {
    if (!open) {
      setHasOpened(true);
      setResetKey((key) => key + 1);
    }
    setOpen((current) => !current);
  };

  const panelStyle =
    placement.mode === "sheet"
      ? undefined
      : {
          width: placement.width,
          right: placement.right,
          maxHeight: placement.maxHeight,
          ...(placement.side === "above" ? { bottom: placement.bottom } : { top: placement.top }),
        };
  // Sheet mode matches FeedbackWidget's own exact bottom-sheet treatment
  // (same breakpoint, same safe-area handling) for visual consistency
  // between the two widgets' narrow-viewport behavior.
  const panelClasses =
    placement.mode === "sheet" ? "inset-x-2 bottom-2 max-h-[calc(100dvh-1rem)] pb-[env(safe-area-inset-bottom)]" : "";

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={toggle}
        aria-label="Contact Aqenra Support"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={panelId}
        // `bottom-24` (not the more typical bottom-4/6) is deliberate,
        // measured against this exact page's real content: AuthShell's
        // own footer sits at the natural bottom of a min-h-screen
        // layout, and on these short-content pages (login/signup) it
        // routinely lands within the viewport even on common mobile and
        // desktop heights — confirmed empirically to collide with a
        // smaller offset at 320/375/390x and even 1280x900. 6rem clears
        // the footer's own measured ~77px height with margin to spare,
        // at every required viewport, re-verified after this change.
        //
        // Hidden while open on narrow screens, same as FeedbackWidget's
        // own identical choice: the panel becomes a full-width bottom
        // sheet there, so the trigger would otherwise sit uselessly
        // underneath it, unreachable either way — the sheet's own Close
        // button, or Escape, close it instead.
        //
        // hideOnNarrowViewport (registration-overlap fix): unconditionally
        // hidden below the same `sm` breakpoint this file's own sheet-mode
        // decision already uses (SHEET_BREAKPOINT_PX, 640px, in
        // floating-panel-position.ts) — reusing that existing convention
        // rather than picking a new one. `max-sm:hidden` is plain
        // `display: none` under that breakpoint, which already removes the
        // button from the tab order and the accessibility tree on its
        // own — no separate `tabIndex`/`aria-hidden` needed. Only the
        // registration page passes this; every other existing consumer
        // (login, and any future one) keeps today's behavior unchanged by
        // simply not passing it.
        className={`focus-visible:ring-focus-ring fixed right-4 bottom-[calc(6rem+env(safe-area-inset-bottom))] z-40 flex h-14 w-14 items-center justify-center rounded-full bg-accent text-white shadow-[var(--aqenra-shadow-lg)] motion-safe:transition-colors hover:bg-accent-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 sm:right-6 ${open ? "max-sm:hidden" : ""} ${hideOnNarrowViewport ? "max-sm:hidden" : ""}`}
      >
        <SupportIcon className="h-6 w-6" />
      </button>

      {hasOpened && (
        <div
          ref={panelRef}
          id={panelId}
          role="dialog"
          aria-modal="false"
          aria-labelledby={titleId}
          aria-describedby={descriptionId}
          hidden={!open}
          style={panelStyle}
          className={`border-border-default bg-surface fixed z-50 flex flex-col overflow-hidden rounded-[var(--aqenra-radius-lg)] border p-6 shadow-[var(--aqenra-shadow-lg)] ${panelClasses}`}
        >
          {/*
            Header (title + Close button) is shrink-0, outside the
            scrollable region below — it must stay reachable even when
            the form content is taller than the available space, per
            this widget's own requirement. Only the form itself scrolls.
          */}
          <div className="flex shrink-0 items-start justify-between gap-4">
            <div>
              <DialogTitle id={titleId}>Aqenra Support</DialogTitle>
              <DialogDescription id={descriptionId}>
                Having trouble signing up or signing in? Send us a message and we&rsquo;ll reply by email.
              </DialogDescription>
            </div>
            <button
              type="button"
              onClick={close}
              aria-label="Close"
              className="focus-visible:ring-focus-ring text-text-muted hover:text-text-primary shrink-0 rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2"
            >
              <CloseIcon className="h-5 w-5" />
            </button>
          </div>

          <div className="mt-4 min-h-0 flex-1 overflow-y-auto">
            <SupportWidgetForm key={resetKey} onClose={close} />
          </div>
        </div>
      )}
    </>
  );
}
