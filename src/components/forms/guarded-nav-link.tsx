"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ComponentProps } from "react";
import { useDashboardUnsavedChangesGuard } from "./dashboard-unsaved-changes-guard";

type GuardedNavLinkProps = Omit<ComponentProps<typeof Link>, "href" | "onNavigate"> & {
  href: string;
  /**
   * F1.2D.2D.1 independent review §6/§9 — runs synchronously, exactly
   * once, strictly at the moment this navigation actually proceeds:
   * either immediately (nothing dirty/pending) or right after the user
   * explicitly confirms "Leave." Never runs for a click that gets
   * blocked (a pending operation), deferred-then-dismissed (Stay), or
   * otherwise prevented. This is the one supported way for a caller to
   * attach a side effect that must fire exactly once, in a fixed order
   * relative to the navigation it accompanies — e.g. NotificationItem's
   * own mark-as-read, which must never fire for a click that the user
   * went on to cancel. Not an atomic operation in any transactional
   * sense: `onBeforeNavigate`'s own callback and the navigation that
   * follows it are two separate dispatches (a client-side mutation call,
   * then a router.push/replace), each independently able to succeed or
   * fail — there is no rollback of one if the other fails, and no shared
   * commit. "Exactly once, correctly ordered" is the actual, verifiable
   * guarantee; "atomic" is not claimed anywhere for this.
   *
   * Deliberately NOT a general composable `onNavigate` (see this
   * component's own header comment for why that composition cannot be
   * supported safely through Next's actual, installed `onNavigate`
   * contract) — restricted to this one, narrower, unambiguous contract
   * instead, matching every actual caller's real need exactly.
   */
  onBeforeNavigate?: () => void;
};

/**
 * F1.2D.2D.1 — a drop-in replacement for `next/link`'s `<Link>` at every
 * dashboard navigation surface (Sidebar, mobile bottom nav, the mobile
 * "More" drawer, Global Search results, Notification links) that can be
 * clicked while a guarded form elsewhere in the dashboard shell holds
 * unsaved changes or a genuinely in-flight Save/Issue operation. Built on
 * `<Link>`'s own supported `onNavigate` prop (Next.js 16), not a
 * hand-rolled `onClick` + modifier-key/target/download check:
 * `onNavigate` already never fires for a modified click (Cmd/Ctrl/Shift/
 * middle-click, which Next itself treats as "open in a new tab" and never
 * intercepts), for `target="_blank"`, for a `download` link, or for an
 * external/cross-origin URL — every one of those already falls straight
 * through to the browser's own native anchor behavior, completely
 * untouched by this component, exactly as they already do for a plain
 * `<Link>`.
 *
 * F1.2D.2D.1 independent review §6 — this component deliberately does
 * NOT accept an arbitrary caller-supplied `onNavigate`. The installed
 * Next.js 16.4.6 `onNavigate` contract (confirmed directly against
 * `node_modules/next/dist/client/app-dir/link.js` and its own
 * `link.d.ts`: `type OnNavigateEventHandler = (event: { preventDefault:
 * () => void }) => void`) hands the handler a bare object with only a
 * `preventDefault` method — there is no `defaultPrevented` (or any other)
 * readable property on it, and Next itself tracks whether THAT specific
 * call cancelled navigation in a closure-local variable invisible to the
 * handler. The original implementation called `event.preventDefault()`
 * unconditionally, ran `guard.confirmIfDirty(...)` (which can navigate
 * immediately), and only THEN invoked a caller-supplied `onNavigate` —
 * by which point this component had already committed to navigating (or
 * deferring-then-navigating); a caller's own `event.preventDefault()`
 * inside that later call had no way to stop anything, since there was
 * nothing left to stop and no shared, readable flag to stop it with. No
 * actual caller in this codebase ever passed `onNavigate` to this
 * component (confirmed by inspection), so this is a latent correctness
 * defect, not a currently-reachable one — fixed here by removing the
 * unsafe composition entirely rather than papering over its ordering:
 * `onBeforeNavigate` (above) is the one, narrower, race-free contract
 * every real caller's actual need (NotificationItem's mark-as-read)
 * maps onto exactly, with no cancellation ambiguity at all.
 *
 * When rendered with no `DashboardUnsavedChangesProvider` ancestor (a
 * direct-render unit test, or any future caller outside the dashboard
 * shell), `useDashboardUnsavedChangesGuard()` returns null and this
 * behaves exactly like the `<Link>` it replaced — no interception, no
 * `event.preventDefault()` of any kind, Next's own internal navigate()
 * proceeds exactly as it would have without this wrapper — the only
 * difference is `onBeforeNavigate` still fires, synchronously, in the
 * same place it always does, matching `UnsavedChangesScope`'s own
 * established "no ancestor, no-op [for the guard itself]" convention.
 *
 * When dirty (and nothing is pending), the navigation is deferred (never
 * cancelled outright): `guard.confirmIfDirty` either runs it immediately
 * (nothing is actually dirty) or opens the one shared confirmation
 * dialog and runs it only if the user explicitly confirms "Leave" — see
 * that function's own doc comment for why nothing here ever clears any
 * scope's own dirty registration itself, and for the separate, stricter
 * "pending" check it performs first. `router.push`/`router.replace` (the
 * exact same calls `<Link>` already makes internally for a same-origin,
 * same-tab click) is what actually performs the deferred navigation, so
 * a destination that doesn't exist, errors, or otherwise never mounts
 * behaves exactly as it already would for an ordinary `<Link>` click —
 * this component adds no new failure mode of its own.
 */
export function GuardedNavLink({
  href,
  replace,
  scroll,
  onBeforeNavigate,
  onClick,
  ...rest
}: GuardedNavLinkProps) {
  const guard = useDashboardUnsavedChangesGuard();
  const router = useRouter();

  return (
    <Link
      href={href}
      replace={replace}
      scroll={scroll}
      onClick={onClick}
      onNavigate={(event) => {
        if (!guard) {
          // No provider ancestor — behave exactly like the plain `<Link>`
          // this replaces: never call `event.preventDefault()`, so
          // Next's own internal navigate() proceeds completely
          // unaffected. `onBeforeNavigate` still fires here, since this
          // IS the moment the (uninterceptable, in this branch)
          // navigation is actually proceeding.
          onBeforeNavigate?.();
          return;
        }
        event.preventDefault();
        guard.confirmIfDirty(() => {
          onBeforeNavigate?.();
          if (replace) router.replace(href, { scroll });
          else router.push(href, { scroll });
        });
      }}
      {...rest}
    />
  );
}
