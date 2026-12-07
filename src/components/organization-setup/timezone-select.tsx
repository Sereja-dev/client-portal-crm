"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { buildTimezoneOptions } from "@/lib/organization-setup/timezone-select-options";
import {
  decideTimezoneSuggestion,
  resolveDetectedSuggestionNotification,
  resolveTimezoneSelectKey,
} from "@/lib/organization-setup/timezone-detection";

function subscribeNoop(): () => void {
  return () => {};
}

// Deliberately trivial, constant snapshots — no Intl call here at all.
// This hook's only job is "has the one guaranteed client-only
// correction render happened yet," a boolean that, once `true` for a
// given component instance, can never become `false` again (there is
// nothing for it to depend on that could regress). Keeping it this
// simple, rather than folding the real `Intl`-based detection into the
// same snapshot the way the original design did, is what lets the
// remount below key off this boolean alone — never off the detected
// value itself, which is free to be recomputed on every render without
// risk, since it only has any real effect during the one render where
// this boolean first flips.
function getClientHasSnapshot(): boolean {
  return true;
}

function getServerHasSnapshot(): boolean {
  return false;
}

function defaultDetector(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/**
 * Timezone searchable-select adoption — the thin Timezone-specific
 * wrapper around the generic SearchableSelect primitive, mirroring
 * `src/components/invoices/currency-select.tsx`'s own shape/uncontrolled
 * convention. Adds exactly one thing Currency's wrapper doesn't need: an
 * optional, one-time suggestion of the browser-detected timezone, gated
 * entirely by the `allowDetectionSuggestion` prop the caller computes
 * (see `company-profile-form.tsx`'s own call site for the exact
 * precedence check — this component never re-derives that decision
 * itself).
 *
 * Remount-race correction (review finding) — architecture, not timing.
 * The original design applied a resolved suggestion by keying
 * `SearchableSelect` on the suggestion's own VALUE, reasoning that
 * `useSyncExternalStore`'s synchronous resolution happens "before any
 * realistic window for user interaction" — an assumption about timing,
 * never enforced. This version removes the assumption instead of
 * trying to prove it narrower: `hasClientSnapshot` (via the trivial
 * `useSyncExternalStore` above — no `Intl` call in it at all) is
 * `false` for the server render and the one client render that must
 * still match it for hydration, and is guaranteed `true` for every
 * render after that, forever, for this component instance — it can
 * never revert. `decideTimezoneSuggestion` turns `hasClientSnapshot`
 * into `disabled: true` for the entire window where it's `false` — a
 * real DOM `disabled` attribute, not a convention — so the control is
 * genuinely non-interactive for exactly as long as the suggestion
 * question is open, under any timing, including a future change that
 * made detection itself asynchronous.
 *
 * The remount below is keyed ONLY on `hasClientSnapshot` (`"pending"`
 * vs. `"resolved"`), never on the detected value — so it happens at
 * most once per component instance, at the one guaranteed moment that
 * boolean flips, and never again afterward no matter what a later
 * render recomputes. This is also why recomputing
 * `decideTimezoneSuggestion` fresh on every render (rather than caching
 * its result some other way) is safe rather than wasteful-but-risky:
 * once the key has settled to `"resolved"`, `SearchableSelect` is an
 * already-mounted uncontrolled component, and prop changes to its
 * `defaultValue` after mount have no effect at all (the same existing
 * uncontrolled-remount convention this file's own call site already
 * relies on for every other field) — so only the one render where the
 * key actually changes can ever make the detected value reach the DOM.
 * Nothing interactive existed before that one render (the control was
 * disabled the entire time leading up to it), so there is nothing a
 * user could have started interacting with for it to discard.
 *
 * `onDetectedSuggestionApplied` (new, separate from `onChange`) fires
 * at most once per component instance — guarded by a ref read and
 * written only inside the `useEffect` below, never during render
 * (`react-hooks/refs`'s own distinction: ref access is fine in event
 * handlers and effects, never in the render body itself) — and only
 * when a real suggestion value is present at the moment this component
 * first becomes interactive. It never fires for a genuine user
 * selection, which is what `onChange` is for. This separation exists so
 * the caller can treat "a suggestion appeared" differently from "the
 * user changed something" for dirty-state purposes (see
 * `company-profile-form.tsx`'s own call site) — conflating the two
 * under one `onChange` was the direct cause of a second review finding
 * (an untouched suggestion alone falsely arming the unsaved-changes
 * warning).
 *
 * Third review finding — a second, later race the fixes above don't by
 * themselves close: `onDetectedSuggestionApplied`'s own `useEffect` is
 * a passive effect, scheduled asynchronously after the enabling-remount
 * commits, not synchronously flushed before the browser can process a
 * real user interaction. A user CAN make a genuine selection (a real
 * `commit()` inside `SearchableSelect` — confirmed directly: its own
 * `onChange` is only ever called from `commit()`, never from mounting
 * with a `defaultValue`) in the window between the control becoming
 * enabled and that effect actually running — and without a guard, the
 * effect would still fire afterward with its own, unaffected inputs and
 * silently overwrite the user's real choice back to the stale detected
 * suggestion, at the call site, in both `baseline` and `currentSnapshot`
 * (not in what's visibly shown or submitted — `SearchableSelect`'s own
 * mounted instance and its hidden FormData input are untouched by this —
 * only in the separate dirty-state bookkeeping, which would then
 * silently fail to warn about an unsaved, real change).
 *
 * `handleChange` below closes this: it sets `userSelectedRef.current =
 * true` SYNCHRONOUSLY, before delegating to the real `onChange` prop,
 * inside the exact same synchronous call chain `commit()` runs in — so
 * no matter which happens first in wall-clock time, by the time the
 * delayed effect's condition is actually checked, it sees whatever is
 * true at THAT moment, which already correctly reflects whether the
 * user has acted. `resolveDetectedSuggestionNotification` (the pure,
 * exhaustively unit-tested decision this reads) is the one place that
 * decision is made; this component only supplies its three inputs and
 * forwards its two-part answer (see that function's own doc comment for
 * why "whether to notify at all" and "whether it's also safe to touch
 * `currentSnapshot` right now" are two separate questions — this is what
 * lets the caller still learn that the detected zone is the field's
 * clean baseline even when a raced user choice means it must leave the
 * visible/submitted value alone).
 *
 * Fourth review finding, folded in via `resolveTimezoneSelectKey` — the
 * remount key was not gated on `shouldDetect` at all, so it changed
 * (forcing a remount) even for the saved-value/prior-submission paths,
 * where the control was never disabled in the first place (a plain,
 * un-disabled `<input>` is natively interactive the instant the browser
 * paints it, before React even attaches its own listeners) — a
 * theoretical window for an extremely-early interaction to be discarded
 * by a remount that path never needed. `resolveTimezoneSelectKey`
 * returns a genuine constant for `shouldDetect === false`, so no
 * remount for that path can happen at all.
 */
export function TimezoneSelect({
  id,
  name,
  value,
  defaultValue,
  onChange,
  onDetectedSuggestionApplied,
  supportedTimezones,
  allowDetectionSuggestion = false,
  disabled,
  required,
  "aria-invalid": ariaInvalid,
  "aria-describedby": ariaDescribedBy,
  detectTimezone,
}: {
  id: string;
  name?: string;
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  /**
   * Fired at most once per component instance, as soon as a real
   * detected suggestion resolves — never for a genuine user selection
   * (that is always `onChange`). The second argument tells the caller
   * whether it is also safe to apply the suggestion to the field's
   * CURRENT visible/submitted value right now (`false` when the user
   * has already made a real selection by the time this fires, per
   * `resolveDetectedSuggestionNotification`'s own doc comment) — the
   * first argument (recording the suggestion as the field's clean
   * baseline) is always safe and always happens regardless.
   */
  onDetectedSuggestionApplied?: (value: string, applyToCurrentSnapshot: boolean) => void;
  supportedTimezones: readonly string[];
  /** Only true when the caller has already established there is neither a prior submitted value nor a persisted one for this field — see this module's own header comment. */
  allowDetectionSuggestion?: boolean;
  disabled?: boolean;
  required?: boolean;
  "aria-invalid"?: boolean | "true" | "false";
  "aria-describedby"?: string;
  /** Test-only seam — defaults to the real `Intl`-based detector. Never passed by production code. */
  detectTimezone?: () => string;
}) {
  const options = buildTimezoneOptions(supportedTimezones);
  const shouldDetect = allowDetectionSuggestion && value === undefined;

  const hasClientSnapshot = useSyncExternalStore(subscribeNoop, getClientHasSnapshot, getServerHasSnapshot);

  const decision = decideTimezoneSuggestion(
    shouldDetect,
    hasClientSnapshot,
    supportedTimezones,
    detectTimezone ?? defaultDetector,
  );

  // Set synchronously, inside the same call chain as a real user
  // selection (see `handleChange` below and this file's own doc comment
  // on the "third review finding") — never during render, never from
  // the effect itself.
  const userSelectedRef = useRef(false);
  function handleChange(nextValue: string) {
    userSelectedRef.current = true;
    onChange?.(nextValue);
  }

  const notifiedRef = useRef(false);
  useEffect(() => {
    const notification = resolveDetectedSuggestionNotification(decision, notifiedRef.current, userSelectedRef.current);
    if (notification.shouldNotify) {
      notifiedRef.current = true;
      onDetectedSuggestionApplied?.(decision.value as string, notification.applyToCurrentSnapshot);
    }
  }, [decision, onDetectedSuggestionApplied]);

  const effectiveDefaultValue = decision.value ?? defaultValue;

  return (
    <SearchableSelect
      key={resolveTimezoneSelectKey(shouldDetect, hasClientSnapshot)}
      id={id}
      name={name}
      value={value}
      defaultValue={effectiveDefaultValue}
      onChange={handleChange}
      options={options}
      disabled={disabled || decision.disabled}
      required={required}
      placeholder="Search time zones…"
      emptyMessage="No matching time zones"
      showUnmatchedValueAsText
      aria-invalid={ariaInvalid}
      aria-describedby={ariaDescribedBy}
    />
  );
}
