"use client";

import { useCallback, useId, useLayoutEffect } from "react";
import { useDashboardUnsavedChangesGuard } from "./dashboard-unsaved-changes-guard";

/**
 * F1.2D.2D.1 independent review §2/§3 — the pending-reporting counterpart
 * to `useReportDirtyState`. Talks DIRECTLY to the dashboard guard (never
 * through `UnsavedChangesScope`), with its own stable `useId()`, so that
 * several independent pending operations under the SAME scope (QuoteForm's
 * own Save and QuoteSendControl's own Issue, both inside one
 * `UnsavedChangesScope`) register as two separate ids in the guard's own
 * pending registry rather than one overwriting the other — see
 * `createScopeIdRegistry`'s own doc comment for why that registry is a
 * Set, never a shared boolean. A no-op wherever no
 * `DashboardUnsavedChangesProvider` ancestor exists (a direct-render unit
 * test, or any future standalone caller), matching every other guard
 * consumer's identical safe-default convention.
 *
 * Returns two synchronous escape hatches, `markPendingNow` and
 * `markSettledNow`, plus a `useLayoutEffect` that keeps the registry
 * reconciled to the real `pending` value as a backstop (in particular,
 * on unmount, and for any caller that only ever passes `pending` through
 * without calling either escape hatch).
 *
 * Both escape hatches exist for the same reason: `pending` (`useTransition`'s
 * own flag, or `useActionState`'s) is NOT a reliable synchronization
 * primitive for this registry, confirmed by direct, reproducible
 * evidence in both directions:
 *
 *   - Becoming pending: `pending` only ever reflects a COMMITTED render,
 *     one render-and-effect round trip after the synchronous click that
 *     triggers it. A navigation dispatched from a separate, near-
 *     simultaneous click could in principle land in that gap.
 *   - Becoming NOT pending: confirmed by a genuine, reproducible test
 *     failure (a duplicate-quote-number Save failure, immediately
 *     followed by a Sidebar click) — React applies state updates
 *     scheduled inside a `startTransition` callback (here, the error
 *     state that makes the failure message visible) at TRANSITION
 *     priority, and the transition's own `isPending` flag settling back
 *     to `false` is not guaranteed to land in the exact same commit,
 *     wall-clock time, as that visible error state. The failure message
 *     was observably already on screen while `pending` — and therefore
 *     this registry, even reconciled via `useLayoutEffect` — was still
 *     `true`, incorrectly blocking the very next navigation attempt as
 *     "an operation is still pending" for longer than the operation
 *     actually was.
 *
 * `markPendingNow`/`markSettledNow` close both gaps the same way:
 * called synchronously, in the exact spot the caller's OWN code already,
 * synchronously, knows the real answer (QuoteForm/QuoteSendControl's own
 * `submitLockRef`/`issueLockRef` acquire/release points) — never
 * inferred from a React value that may not have committed, or settled,
 * yet. Calling either is always optimistic-but-safe: the `pending`-driven
 * effect below still runs on every real render and reconciles the
 * registry back to the authoritative value regardless, so a caller that
 * forgets to call `markSettledNow` on some branch, or calls
 * `markPendingNow` for a submission that is then rejected before it
 * truly begins, is never left permanently stuck — only, at worst,
 * briefly out of sync until the next render settles it.
 */
export function useReportPendingState(pending: boolean): {
  markPendingNow: () => void;
  markSettledNow: () => void;
} {
  const guard = useDashboardUnsavedChangesGuard();
  const id = useId();

  useLayoutEffect(() => {
    guard?.setScopePending(id, pending);
    return () => guard?.setScopePending(id, false);
  }, [guard, id, pending]);

  const markPendingNow = useCallback(() => {
    guard?.setScopePending(id, true);
  }, [guard, id]);

  const markSettledNow = useCallback(() => {
    guard?.setScopePending(id, false);
  }, [guard, id]);

  return { markPendingNow, markSettledNow };
}
