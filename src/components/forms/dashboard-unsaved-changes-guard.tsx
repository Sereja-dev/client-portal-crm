"use client";

import {
  createContext,
  useCallback,
  useContext,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ConfirmDialog,
  type ConfirmDialogHandle,
} from "@/components/ui/confirm-dialog";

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
   * The one thing every guarded navigation surface (Sidebar, mobile nav,
   * the organization switcher) calls through. When nothing is currently
   * registered dirty, `run` executes immediately — no dialog, no delay.
   * When something is dirty, `run` is deferred until the user explicitly
   * confirms "Leave" in the shared dialog; choosing "Stay" simply closes
   * the dialog and `run` never executes. Calling this again before a
   * previous call is resolved replaces which `run` will fire on
   * confirmation (the most recent request wins) without closing or
   * reopening the dialog if it is already open — so several navigation
   * attempts in quick succession can never stack more than one dialog.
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
  const dirtyScopeIdsRef = useRef<Set<string>>(new Set());
  const pendingRunRef = useRef<(() => void) | null>(null);
  const dialogRef = useRef<ConfirmDialogHandle>(null);
  // Only ever read to decide whether a dialog is already open (so a
  // second guarded click updates `pendingRunRef` without opening a
  // second dialog) — never used to gate whether confirmIfDirty defers
  // at all, which always reads the ref's own live Set size instead.
  const [isDialogOpen, setIsDialogOpen] = useState(false);

  const setScopeDirty = useCallback((scopeId: string, dirty: boolean) => {
    if (dirty) dirtyScopeIdsRef.current.add(scopeId);
    else dirtyScopeIdsRef.current.delete(scopeId);
  }, []);

  const confirmIfDirty = useCallback(
    (run: () => void) => {
      if (dirtyScopeIdsRef.current.size === 0) {
        run();
        return;
      }
      pendingRunRef.current = run;
      if (!isDialogOpen) {
        setIsDialogOpen(true);
        dialogRef.current?.open();
      }
    },
    [isDialogOpen],
  );

  return (
    <DashboardUnsavedChangesContext.Provider
      value={{ setScopeDirty, confirmIfDirty }}
    >
      {children}
      <ConfirmDialog
        ref={dialogRef}
        title="Leave without saving?"
        description="You have unsaved changes. If you leave now, those changes will be lost."
        confirmLabel="Leave"
        cancelLabel="Stay"
        destructive
        onConfirm={() => {
          pendingRunRef.current?.();
        }}
        onClose={() => {
          // Fires for every way this dialog can close — Leave, Stay,
          // Escape, or a backdrop click — always after onConfirm (above)
          // already ran for the Leave case, so this never races it:
          // clearing here is unconditional and idempotent, and is what
          // correctly discards a stale pending run for every path that
          // was never an explicit Leave.
          setIsDialogOpen(false);
          pendingRunRef.current = null;
        }}
      />
    </DashboardUnsavedChangesContext.Provider>
  );
}
