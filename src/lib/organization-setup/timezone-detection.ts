/**
 * Timezone searchable-select adoption — the one pure, browser-free
 * acceptance rule for a client-detected timezone suggestion (precedence
 * items C/D of the feature's own spec). Deliberately takes `detect` as a
 * parameter rather than calling `Intl.DateTimeFormat().resolvedOptions
 * ().timeZone` itself, so this can be fully unit-tested (unavailable/
 * throwing/unsupported detection, no real browser or jsdom Intl needed).
 *
 * Whether this function is even called at all — i.e. precedence items
 * A/B, "a prior submission or an existing persisted value always wins"
 * — is decided one layer up, at the call site in
 * `company-profile-form.tsx`, using the exact same
 * `state.values?.timezone !== undefined` / `profile.timezone !== null`
 * checks `fieldDefault()` itself already uses for every other field on
 * this form. This function only ever answers "is the detected zone one
 * we can safely suggest," never "should we even look."
 *
 * No alias/canonicalization mapping: confirmed directly (see this
 * change's own commit message / PR description for the concrete
 * findings) that this runtime's `Intl.supportedValuesOf("timeZone")`
 * does not even include the literal string "UTC" — a value a real
 * browser commonly reports for a UTC-configured device — so a detected
 * value that isn't literally present in the caller's own supported list
 * must be treated as unsupported and refused, never guessed or mapped
 * to a "closest" equivalent.
 */
export function resolveDetectedTimezoneSuggestion(
  supportedTimezones: readonly string[],
  detect: () => string,
): string | null {
  let detected: string;
  try {
    detected = detect();
  } catch {
    return null;
  }

  if (typeof detected !== "string" || detected.length === 0) {
    return null;
  }

  return supportedTimezones.includes(detected) ? detected : null;
}

/**
 * Timezone searchable-select adoption, remount-race correction — the
 * complete, pure decision for what `TimezoneSelect` renders, including
 * whether the control is interactive at all. Review finding: the
 * original design applied a resolved suggestion via a `key` change
 * (forcing `SearchableSelect` to remount), reasoning that
 * `useSyncExternalStore`'s synchronous resolution happens "before any
 * realistic window for user interaction" — an assumption about timing,
 * never actually enforced or tested, and exactly the kind of reasoning
 * that breaks the moment detection stops being perfectly synchronous
 * (a slower device, React concurrent rendering, or a future code change
 * that makes detection genuinely async).
 *
 * The fix removes the assumption instead of trying to prove it: while
 * `hasClientSnapshot` is `false` (the server-rendered pass, and the one
 * client pass that must still match it for hydration), this returns
 * `disabled: true` and never even calls `detect` — the control is
 * genuinely non-interactive (a real `disabled` DOM attribute, not a
 * soft convention), so no user interaction can occur during this
 * window under any timing, by construction, not by observation. Once
 * `hasClientSnapshot` becomes `true`, this delegates to
 * `resolveDetectedTimezoneSuggestion` — freely recomputed on every
 * later render too, which is safe rather than risky specifically
 * because the caller (`TimezoneSelect`) keys its one permitted remount
 * on `hasClientSnapshot` alone, never on this function's own return
 * value. That remount can only ever happen once (the boolean it's
 * keyed on cannot revert), so even if `detect` were ever made to
 * report something different on a later call, the only render where
 * this function's answer could reach the DOM has already passed —
 * nothing a user has since done can be retroactively overwritten.
 *
 * `shouldDetect === false` (an existing persisted value, or a value
 * already submitted once — including explicitly empty — per this
 * feature's own precedence items A/B, decided one layer up exactly as
 * `resolveDetectedTimezoneSuggestion`'s own header comment describes)
 * always returns `{ disabled: false, value: null }` regardless of
 * `hasClientSnapshot` — this path never shows a pending/disabled frame
 * at all, preserving the exact behavior those cases already had before
 * this feature existed.
 */
export type TimezoneSuggestionDecision = { disabled: true; value: null } | { disabled: false; value: string | null };

export function decideTimezoneSuggestion(
  shouldDetect: boolean,
  hasClientSnapshot: boolean,
  supportedTimezones: readonly string[],
  detect: () => string,
): TimezoneSuggestionDecision {
  if (!shouldDetect) {
    return { disabled: false, value: null };
  }
  if (!hasClientSnapshot) {
    return { disabled: true, value: null };
  }
  return { disabled: false, value: resolveDetectedTimezoneSuggestion(supportedTimezones, detect) };
}

/**
 * Second remount-race review finding — `decideTimezoneSuggestion` closes
 * the window before the control becomes interactive, but the one-time
 * `onDetectedSuggestionApplied` notification fires from a passive
 * `useEffect`, which React schedules asynchronously after commit (not
 * synchronously flushed before the browser can process a real, already-
 * queued user interaction). So a user CAN make a real selection — a
 * genuine `commit()` inside `SearchableSelect`, confirmed by reading
 * that file directly: `onChange` is only ever called from `commit()`,
 * never from mounting with a `defaultValue` — in the (now narrow, but
 * real) window between the control becoming enabled and that effect
 * actually running.
 *
 * This is timing-independent by construction, not by observation:
 * `userHasSelected` is expected to be read from a ref the caller sets
 * SYNCHRONOUSLY inside the real `onChange` handler, before delegating to
 * the original `onChange` prop (see `TimezoneSelect`'s own
 * `handleChange`) — so whichever actually happens first in wall-clock
 * time, this function's answer, computed at the moment the effect
 * actually runs, always reflects the truth at that moment. No ordering
 * assumption is required for this function itself to be correct; only
 * the caller's ref-write placement matters, and that is a one-line,
 * directly-readable guarantee rather than a timing claim.
 *
 * Third review finding, on this same race — an earlier version of this
 * function simply refused to notify at all once `userHasSelected` was
 * true, which correctly stopped the user's real choice from being
 * overwritten, but as a side effect left `baseline.timezone` stuck at
 * its ORIGINAL value (the organization's true persisted state, `null`
 * for a brand-new org) forever, since nothing else ever moves it. That
 * meant: if the user picked a different zone B, then changed their mind
 * and picked the originally-suggested zone A again, the field would
 * still show dirty — baseline never learned that A was ever the clean
 * suggestion, even though the visible/submitted value now exactly
 * matches it again. The fix splits what "notify" even means into two
 * independent questions: whether to notify the caller AT ALL (so it can
 * record that A is the field's clean baseline — always safe to do,
 * regardless of timing, since moving `baseline` alone never touches
 * what's visible or submitted), and SEPARATELY, whether it's also safe
 * to force `currentSnapshot` to A right now (only when the user hasn't
 * already chosen something else — this is the actual race-sensitive
 * part, and the only thing the previous, stricter version was right to
 * gate). `shouldNotify` therefore no longer depends on `userHasSelected`
 * at all — the one-time notification always fires once a real suggestion
 * resolves — while `applyToCurrentSnapshot` folds `userHasSelected` back
 * in to protect exactly the thing that actually needs protecting.
 */
export type DetectedSuggestionNotification = {
  shouldNotify: boolean;
  applyToCurrentSnapshot: boolean;
};

export function resolveDetectedSuggestionNotification(
  decision: TimezoneSuggestionDecision,
  alreadyNotified: boolean,
  userHasSelected: boolean,
): DetectedSuggestionNotification {
  const shouldNotify = !decision.disabled && decision.value !== null && !alreadyNotified;
  return { shouldNotify, applyToCurrentSnapshot: shouldNotify && !userHasSelected };
}

/**
 * Second remount-race review finding, part two — the original
 * `key={hasClientSnapshot ? "resolved" : "pending"}` remount was not
 * gated on `shouldDetect` at all, so it fired for every render of
 * `TimezoneSelect`, including the saved-value/prior-submission paths
 * where `shouldDetect` is `false` and the control was never disabled in
 * the first place (confirmed: `decideTimezoneSuggestion`'s own
 * `shouldDetect === false` branch always returns `disabled: false`,
 * independent of `hasClientSnapshot`). A browser attaches native
 * interactivity to server-rendered HTML the instant it's painted,
 * independent of React's own hydration completing — a plain `<input>`
 * with no `disabled` attribute can receive focus/typing before React
 * has attached any listeners at all. For those paths, an unconditional
 * key change still happening when `hasClientSnapshot` flips would force
 * a full remount (React unmounts the old DOM node, mounts a fresh one)
 * that could discard an extremely-early user interaction landed on the
 * pre-hydration DOM, even though that path was never meant to show any
 * pending/resolved transition at all. This function makes the key a
 * genuine constant for `shouldDetect === false` — it never changes, so
 * no remount for that path can ever happen, eliminating the window
 * entirely rather than narrowing it.
 */
export function resolveTimezoneSelectKey(shouldDetect: boolean, hasClientSnapshot: boolean): string {
  if (!shouldDetect) {
    return "static";
  }
  return hasClientSnapshot ? "resolved" : "pending";
}
