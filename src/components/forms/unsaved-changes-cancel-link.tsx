"use client";

import { useRef, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/confirm-dialog";
import { useUnsavedChangesScope } from "./unsaved-changes-scope";
import { useDashboardUnsavedChangesGuard } from "./dashboard-unsaved-changes-guard";
import { GuardedNavLink } from "./guarded-nav-link";

/**
 * Forms Improvement Slice C1a — a drop-in replacement for the plain
 * `next/link` `<Link>` every target form's own Cancel/Back control
 * already is (`/invoices`, `/recurring-invoices`, `/quotes` — see each
 * page's own existing JSX, unchanged here in label/styling/destination/
 * placement). Reads `isDirty` from the nearest `UnsavedChangesScope`
 * ancestor; when pristine (or when rendered with no Scope at all) it
 * behaves exactly like the `Link` it replaced — no dialog, no click
 * delay, immediate navigation.
 *
 * F1.2D.2D.1 independent review §2 — "Inspect the existing page-local
 * Cancel/Back path as well. It must not provide an unintended bypass
 * during pending operations." It did: this component's own click
 * handler only ever consulted `isDirty`, so clicking Back while a
 * genuinely in-flight, not-yet-dirty operation was pending (QuoteSendControl's
 * own Issue on an already-saved, clean DRAFT Quote) navigated away with
 * ZERO protection of any kind — no dialog at all, confirmed by direct
 * inspection of the previous version of this file. And even while
 * dirty, confirming "Leave" here called its own separate `router.push`,
 * which could race the form's own eventual success redirect exactly the
 * same way the dashboard guard's `GuardedNavLink` could (the same
 * confirmed defect this independent review's own §2 raised).
 *
 * Fixed by literally BECOMING a `GuardedNavLink` whenever a
 * `DashboardUnsavedChangesGuard` is mounted (it always is, in
 * production — this component's own page always lives inside
 * (dashboard)/layout.tsx's provider) — not a second, hand-rolled
 * `onClick`+`event.preventDefault()` composition. An earlier version of
 * this fix did exactly that by hand, and in doing so introduced a new
 * regression caught before landing: unconditionally calling
 * `event.preventDefault()` in a plain `onClick` also hijacks a
 * modified click (Ctrl/Cmd/Shift/middle-click) or any other case that
 * should fall through to the browser's own native anchor behavior —
 * `onClick` fires for ALL of those (Next's own documented distinction
 * from `onNavigate`), so a hand-rolled version has no way to exempt
 * them the way `onNavigate` already, natively, does.  Delegating to
 * `GuardedNavLink` reuses that exemption, the pending-block-with-
 * feedback check, and the shared "Leave without saving?" dialog exactly
 * as every other guarded surface already does — this component no
 * longer needs, or has, any navigation logic of its own for the
 * guard-mounted case. Falls back to the original, purely local,
 * dirty-only `onClick` behavior only when no guard is mounted at all (a
 * direct-render unit test, or any hypothetical future caller outside
 * the dashboard shell), preserving this component's own pre-existing
 * standalone behavior exactly.
 */
export function UnsavedChangesCancelLink({
  href,
  className,
  children,
}: {
  href: string;
  className?: string;
  children: ReactNode;
}) {
  const scope = useUnsavedChangesScope();
  const guard = useDashboardUnsavedChangesGuard();
  const router = useRouter();
  const dialogRef = useRef<ConfirmDialogHandle>(null);
  const isDirty = scope?.isDirty ?? false;

  if (guard) {
    return (
      <GuardedNavLink
        href={href}
        className={className}
        // Tears down this Scope's own active beforeunload listener for
        // this specific, explicitly-confirmed (or never-even-dirty)
        // navigation — never a global suppression. Harmless and
        // idempotent when already clean. Fires exactly once, strictly
        // when this navigation actually proceeds (see
        // GuardedNavLink's own `onBeforeNavigate` doc comment) —
        // never for a modified click, which this branch no longer
        // intercepts at all.
        onBeforeNavigate={() => scope?.setIsDirty(false)}
      >
        {children}
      </GuardedNavLink>
    );
  }

  return (
    <>
      <Link
        href={href}
        className={className}
        onClick={(event) => {
          if (!isDirty) return;
          event.preventDefault();
          dialogRef.current?.open();
        }}
      >
        {children}
      </Link>
      <ConfirmDialog
        ref={dialogRef}
        title="Leave without saving?"
        description="You have unsaved changes. If you leave now, those changes will be lost."
        confirmLabel="Leave"
        cancelLabel="Stay"
        destructive
        onConfirm={() => {
          scope?.setIsDirty(false);
          router.push(href);
        }}
      />
    </>
  );
}
