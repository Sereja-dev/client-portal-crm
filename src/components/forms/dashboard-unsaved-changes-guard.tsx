"use client";

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import {
  ConfirmDialog,
  type ConfirmDialogHandle,
} from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/toast/toast-provider";
import { createScopeIdRegistry } from "@/lib/forms/scope-id-registry";

export type DashboardUnsavedChangesGuard = {
  /**
   * Registers (or clears) one scope's own current dirty state under a
   * stable, caller-supplied id. Never a single shared boolean — a Set
   * keyed by id is what lets several independent guarded scopes coexist
   * (one becoming clean, or unmounting, must never erase another's own
   * registration) and what makes repeated/duplicate calls for the same
   * id (e.g. React Strict Mode's double effect invocation) naturally
   * idempotent: adding or deleting the same key twice is a no-op the
   * second time.
   */
  setScopeDirty: (scopeId: string, dirty: boolean) => void;
  /**
   * F1.2D.2D.1 independent review §2/§3 — registers (or clears) one
   * genuinely in-flight mutating operation (a Save, or a Quote's own
   * separate Issue) under its own stable, caller-supplied id — a
   * SEPARATE registry from `setScopeDirty`'s own, because pending and
   * dirty are independent facts: a just-saved, now-clean Quote can still
   * have an Issue request outstanding, and a Save in flight does not, by
   * itself, mean the form is currently dirty. Every registered-pending
   * id takes absolute priority over the dirty-confirmation flow in
   * `confirmIfDirty` below — see that function's own doc comment for
   * why a misleading "Leave without saving?" prompt must never be shown
   * for a mutation that has already been submitted.
   */
  setScopePending: (scopeId: string, pending: boolean) => void;
  /**
   * The one thing every guarded navigation surface (Sidebar, mobile nav,
   * the organization switcher, Global Search, Notifications, the
   * page-local Cancel/Back link) calls through.
   *
   * Checked in this fixed order, every call:
   *
   *   1. Pending — if ANY scope has a genuinely in-flight Save/Issue
   *      operation registered, this navigation is BLOCKED outright: `run`
   *      is never called, never queued, and never fires later once the
   *      operation settles — the user is given clear, accessible feedback
   *      (a toast) and must simply try again once it's done. This is
   *      deliberately not a confirmation dialog: a "Leave without saving?"
   *      prompt would be actively misleading for an operation that has
   *      already been submitted, and queuing the navigation to fire
   *      automatically once the operation settles is exactly the
   *      "unexpectedly executes later" hazard this task's own brief
   *      forbids. Never cancels the underlying server mutation and never
   *      causes a duplicate submission — this function never touches the
   *      mutation at all, only the navigation attempt.
   *   2. Dirty — when nothing is dirty either, `run` executes immediately
   *      — no dialog, no delay. When something is dirty, `run` is
   *      deferred until the user explicitly confirms "Leave" in the
   *      shared dialog; choosing "Stay" simply closes the dialog and
   *      `run` never executes. Calling this again before a previous call
   *      is resolved replaces which `run` will fire on confirmation (the
   *      most recent request wins) without closing or reopening the
   *      dialog if it is already open (queried directly from the native
   *      `<dialog>` element itself — see ConfirmDialogHandle's own
   *      `isOpen` doc comment for why this, and not a parallel piece of
   *      React state, is what keeps this decision race-free) — so
   *      several navigation attempts in quick succession can never stack
   *      more than one dialog.
   *
   * Deliberately never clears any scope's own dirty registration itself,
   * on "Leave" or otherwise: that registration only ever changes because
   * the scope it belongs to reports a new value, or unmounts. A `run`
   * that actually navigates away unmounts the dirty scope as a natural
   * side effect, which is what removes its registration — the exact
   * same path an already-confirmed, ordinary navigation takes. A `run`
   * that does not result in navigation (the destination page never
   * mounts, the action fails, or the current form is simply still here
   * for any other reason) leaves the registration exactly as it was,
   * so the current unsaved form is never silently left unprotected.
   */
  confirmIfDirty: (run: () => void) => void;
};

const DashboardUnsavedChangesContext =
  createContext<DashboardUnsavedChangesGuard | null>(null);

/**
 * `useContext` returning `null` (rendered outside this provider — a
 * direct-render unit test, or a layout that never mounts it) is the
 * same deliberate, safe default `UnsavedChangesScope`'s own context
 * already establishes: every consumer below falls back to behaving as
 * if nothing were ever dirty, never throwing.
 */
export function useDashboardUnsavedChangesGuard(): DashboardUnsavedChangesGuard | null {
  return useContext(DashboardUnsavedChangesContext);
}

/**
 * F1.2D.2D.1 — the one shared place every guarded dashboard navigation
 * surface (desktop Sidebar, mobile bottom nav + "More" drawer, the
 * organization switcher) defers to before actually leaving a page that
 * might hold unsaved form content. Scoped to exactly one mount of the
 * authenticated dashboard shell ((dashboard)/layout.tsx wraps Sidebar,
 * Header, MobileNavigation and `children` together in this one
 * provider) — never an application-wide singleton: a different browser
 * tab, a different request, or any other layout gets its own separate
 * instance, exactly like React context always does.
 *
 * The dirty registry itself is a plain `Set<string>` kept in a ref, not
 * React state: registering or clearing one scope's own dirty flag
 * (`setScopeDirty`, called on every keystroke-driven dirty/clean
 * transition by every guarded form via `useReportDirtyState`) never
 * triggers a re-render anywhere in this provider's whole subtree —
 * Sidebar/Header/MobileNavigation only ever consult the registry
 * lazily, at the moment a guarded link is actually clicked
 * (`confirmIfDirty`), never reactively during render. This is what
 * keeps every keystroke in a guarded form exactly as cheap as it
 * already was before this provider existed.
 *
 * Holds no form content, financial values, or personal data of any
 * kind — only opaque scope ids and a plain boolean each, and nothing
 * here is ever written to localStorage/sessionStorage/a cookie/the
 * database. The registry is pure, in-memory React state; it is
 * discarded exactly like any other component state on unmount
 * (navigating away from the whole dashboard shell, closing the tab, or
 * a full reload) — there is nothing to persist across those boundaries
 * and nothing here attempts to.
 */
export function DashboardUnsavedChangesProvider({
  children,
}: {
  children: ReactNode;
}) {
  const dirtyRegistryRef = useRef(createScopeIdRegistry());
  const pendingRegistryRef = useRef(createScopeIdRegistry());
  const pendingRunRef = useRef<(() => void) | null>(null);
  const dialogRef = useRef<ConfirmDialogHandle>(null);
  const { showToast } = useToast();

  const setScopeDirty = useCallback((scopeId: string, dirty: boolean) => {
    dirtyRegistryRef.current.set(scopeId, dirty);
  }, []);

  const setScopePending = useCallback((scopeId: string, pending: boolean) => {
    pendingRegistryRef.current.set(scopeId, pending);
  }, []);

  const confirmIfDirty = useCallback(
    (run: () => void) => {
      // F1.2D.2D.1 independent review §2/§3 — checked first, and
      // unconditionally: a genuinely in-flight operation blocks this
      // navigation outright, regardless of whether anything is also
      // dirty. `run` is neither called nor stored anywhere — there is
      // nothing left to execute later once the operation settles, and
      // no dialog of any kind opens for it (a "Leave without saving?"
      // prompt would misrepresent a mutation that has already been
      // submitted as something the user could still simply discard).
      if (pendingRegistryRef.current.hasAny) {
        // F1.2D.2D.1 independent review (final round) §7 — "save" was
        // inaccurate: this same block also fires for a Quote Issue, an
        // Invoice Issue, and an Invoice Send, none of which is a save.
        showToast(
          "Please wait for the current operation to finish before leaving this page.",
          "error",
        );
        return;
      }
      if (!dirtyRegistryRef.current.hasAny) {
        run();
        return;
      }
      pendingRunRef.current = run;
      // Reads the native <dialog>'s own `open` state directly (see
      // ConfirmDialogHandle's own `isOpen` doc comment) rather than a
      // parallel piece of React state — this is what makes "is the
      // dialog already open" race-free against a second guarded click
      // landing before any render could otherwise have committed.
      if (!dialogRef.current?.isOpen()) {
        dialogRef.current?.open();
      }
    },
    [showToast],
  );

  // Independent review (post-§3 correction) — confirmed by direct
  // reproduction to matter, not merely theoretical: `showToast` (called
  // from the pending-blocked branch above) updates `ToastProvider`'s own
  // state, which re-renders its entire subtree — including this
  // provider — regardless of whether anything THIS component owns
  // actually changed. Without this `useMemo`, that cascade produces a
  // brand-new `guard` object on every such render, and every consumer's
  // own registration effect depends on `guard` by reference — so an
  // unrelated toast elsewhere in the tree was observed to cause a
  // registered scope's effect to tear down and re-run even though its
  // own `pending`/`isDirty` value never actually changed. Memoized on
  // the three already-individually-stable (`useCallback`) functions, so
  // this object's own identity now only ever changes when one of them
  // genuinely would.
  const guard = useMemo(
    () => ({ setScopeDirty, setScopePending, confirmIfDirty }),
    [setScopeDirty, setScopePending, confirmIfDirty],
  );

  return (
    <DashboardUnsavedChangesContext.Provider value={guard}>
      {children}
      <ConfirmDialog
        ref={dialogRef}
        title="Leave without saving?"
        description="You have unsaved changes. If you leave now, those changes will be lost."
        confirmLabel="Leave"
        cancelLabel="Stay"
        destructive
        onConfirm={() => {
          // F1.2D.2D.1 independent review §7 — consumed at most once:
          // cleared from this ref BEFORE it runs, not after, so nothing
          // (including this same callback, were it ever somehow invoked
          // twice) can ever read and re-invoke an already-fired run.
          const run = pendingRunRef.current;
          pendingRunRef.current = null;
          run?.();
        }}
        // F1.2D.2D.1 independent review (final round) §3 — CONFIRMED,
        // directly reproduced defect: this dialog is one single, shared
        // instance reused across every successive confirmIfDirty call,
        // and `close()` only QUEUES the native `close` event as a
        // browser task rather than firing it synchronously. A
        // reproduction (Stay dismissing one confirmation, then — within
        // the SAME synchronous script, before that queued close event
        // had any chance to run — a second, different guarded
        // navigation opening a fresh confirmation on this same dialog)
        // showed the first confirmation's own now-stale `onClose` firing
        // AFTER the second confirmation's own run had already been
        // stored, erasing it — confirming "Leave" on the reopened
        // dialog then silently did nothing at all. Fixed by moving the
        // clear onto `onDismiss` (see ConfirmDialog's own doc comment),
        // which fires synchronously, in the SAME script as each
        // dismissal gesture (Stay, backdrop, Escape) — strictly before
        // `close()` is ever called, so nothing can be stored for a
        // DIFFERENT, later request before this one has already been
        // cleared. `onClose` no longer touches `pendingRunRef` at all —
        // it has no reliable way to tell a stale close apart from a
        // current one, and no longer needs to.
        onDismiss={() => {
          pendingRunRef.current = null;
        }}
      />
    </DashboardUnsavedChangesContext.Provider>
  );
}
