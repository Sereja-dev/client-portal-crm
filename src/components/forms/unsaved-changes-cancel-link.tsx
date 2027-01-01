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
 *
 * F1.2D.2D.1 independent review (final round) §2 — a later version of
 * the fix above passed `onBeforeNavigate={() => scope?.setIsDirty(false)}`
 * to `GuardedNavLink`, clearing this Scope's own dirty flag synchronously
 * the moment "Leave" was confirmed — before `router.push` had any chance
 * to actually unmount this page. Investigated directly, with a held
 * navigation request (the destination's RSC fetch intercepted and kept
 * open for 500ms+ after confirming "Leave"): the original form stayed
 * mounted throughout, as expected, and a second guarded navigation
 * attempt during that window still showed the dialog — but ONLY because
 * of an unrelated, incidental side effect: `UnsavedChangesScope`'s own
 * context value (`{isDirty, setIsDirty}`) is a fresh object literal on
 * every one of ITS OWN renders, so the `setIsDirty(false)` call's own
 * re-render produced a new `scope` reference, which re-triggered
 * QuoteForm's own `useReportDirtyState` effect (dependent on `[isDirty,
 * scope]`) — and since the form's OWN underlying dirty computation had
 * never actually changed (the same unsaved edit is still on screen),
 * that effect immediately re-asserted `setIsDirty(true)`, undoing the
 * clear within the same commit. This is correct-by-accident, not
 * correct-by-design: it depends on the wrapped form still being mounted
 * and still reporting dirty, and would silently stop protecting the
 * moment `UnsavedChangesScope`'s own context value were ever memoized
 * (a perfectly reasonable future change nobody would expect to also
 * remove a navigation guard) or the moment this link were ever used
 * without a form actively re-reporting. The explicit clear was never
 * actually necessary: `beforeunload` already only ever protects
 * reload/tab-close, never an in-app transition (see `UnsavedChangesScope`'s
 * own doc comment), and the dirty registration already tears down
 * correctly, every time, through this Scope's own unmount cleanup —
 * exactly how every other `GuardedNavLink` consumer (Sidebar, mobile
 * nav) already relies on it, with no `onBeforeNavigate` of its own at
 * all. Removed here too, from both the guard-mounted path and the
 * no-guard fallback's own `onConfirm` (the identical risk, without even
 * the accidental self-healing to mask it, since nothing here is specific
 * to the dashboard guard) — dirty-state protection for a confirmed
 * navigation that turns out to be a no-op, fails, or is simply slow now
 * stays active for as long as this page's own form genuinely is, with
 * no reliance on any other component's own incidental re-render timing.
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
      <GuardedNavLink href={href} className={className}>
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
          // Deliberately does NOT call scope?.setIsDirty(false) here —
          // see this component's own header comment (F1.2D.2D.1
          // independent review, final round, §2) for why an explicit
          // clear is neither necessary nor safe. Natural unmount, once
          // this navigation actually lands, is what clears it.
          router.push(href);
        }}
      />
    </>
  );
}
