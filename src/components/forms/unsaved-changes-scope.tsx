"use client";

import { createContext, useContext, useEffect, useId, useState, type ReactNode } from "react";
import { useDashboardUnsavedChangesGuard } from "./dashboard-unsaved-changes-guard";

type UnsavedChangesContextValue = {
  isDirty: boolean;
  setIsDirty: (dirty: boolean) => void;
};

const UnsavedChangesContext = createContext<UnsavedChangesContextValue | null>(null);

/**
 * Forms Improvement Slice C1a — the one piece of state every guarded
 * form page needs to share between two otherwise-unrelated siblings: the
 * page's own existing Cancel/Back `<Link>` (still rendered by the
 * Server Component page, in its own exact original place — see
 * `UnsavedChangesCancelLink`'s own header comment for why) and the form
 * itself (InvoiceForm/RecurringInvoiceForm/QuoteForm), which is the only
 * thing that actually knows whether the current state materially differs
 * from its own initial baseline.
 *
 * `useContext` returning `null` (no ancestor `UnsavedChangesScope`) is
 * the deliberate, safe default everywhere this context is read —
 * `UnsavedChangesCancelLink` falls back to behaving like a plain,
 * unguarded `Link`, and a form rendered standalone (e.g. a direct-render
 * unit test) simply never calls `setIsDirty`. Neither call site requires
 * a new prop on any form's own public signature.
 *
 * Deliberately NOT a general-purpose navigation/router framework — this
 * context carries exactly one boolean and its setter, is only ever
 * wrapped around one page's own existing header+form region (purely
 * structural; Next.js already supports passing Server Component output
 * as `children` into a Client Component boundary like this one, so no
 * page needs to become a Client Component to use it), and is consumed
 * by exactly two component kinds: the guarded Cancel/Back link, and the
 * one form it wraps.
 *
 * F1.2D.2D.1 — additionally reports this exact same `isDirty` into the
 * dashboard-wide `DashboardUnsavedChangesProvider`, if any is mounted
 * above this Scope (it always is, in production — this Scope lives
 * inside (dashboard)/layout.tsx's own provider — but never for a
 * direct-render unit test, which gets the same safe no-op default this
 * component's own context already uses). `useId()` gives every mounted
 * Scope instance its own stable key, unique for as long as it stays
 * mounted and never reused after unmount, so two different guarded
 * pages (or, in principle, two Scopes on the same page) can never
 * overwrite each other's own registration — only an explicit `false`
 * report, or this effect's own cleanup on unmount, ever removes this
 * one scope's own entry. The cleanup fires on every unmount, including
 * React Strict Mode's own extra mount/unmount/mount cycle, and is
 * idempotent either way: clearing an id that is already clear is a
 * no-op.
 */
export function UnsavedChangesScope({ children }: { children: ReactNode }) {
  const [isDirty, setIsDirty] = useState(false);
  useBeforeUnloadGuard(isDirty);

  const scopeId = useId();
  const dashboardGuard = useDashboardUnsavedChangesGuard();
  useEffect(() => {
    dashboardGuard?.setScopeDirty(scopeId, isDirty);
    return () => dashboardGuard?.setScopeDirty(scopeId, false);
  }, [dashboardGuard, scopeId, isDirty]);

  return <UnsavedChangesContext.Provider value={{ isDirty, setIsDirty }}>{children}</UnsavedChangesContext.Provider>;
}

export function useUnsavedChangesScope(): UnsavedChangesContextValue | null {
  return useContext(UnsavedChangesContext);
}

/**
 * The hard-unload layer — registers the browser's own native
 * `beforeunload` prompt only while `isDirty` is true, and removes it the
 * instant that stops being the case (including on unmount). This is a
 * genuinely separate browser mechanism from the in-app Cancel/Back guard
 * (`UnsavedChangesCancelLink`): an in-app `<Link>`/`router.push`
 * client-side transition never fires `beforeunload` at all (Forms
 * Improvement Slice C1's own readiness audit, §C/§P) — this effect is
 * the ONLY thing that protects against reload, tab/window close, or
 * navigating to a different origin. Browsers own and ignore any custom
 * message text; `event.returnValue` is set only because legacy engines
 * require a truthy value to show their own built-in prompt at all — no
 * custom copy is attempted or promised.
 */
function useBeforeUnloadGuard(isDirty: boolean): void {
  useEffect(() => {
    if (!isDirty) return;

    function handleBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = "";
    }

    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [isDirty]);
}
