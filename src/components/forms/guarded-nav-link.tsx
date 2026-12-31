"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ComponentProps } from "react";
import { useDashboardUnsavedChangesGuard } from "./dashboard-unsaved-changes-guard";

type GuardedNavLinkProps = Omit<ComponentProps<typeof Link>, "href"> & {
  href: string;
};

/**
 * F1.2D.2D.1 — a drop-in replacement for `next/link`'s `<Link>` at every
 * dashboard navigation surface (Sidebar, mobile bottom nav, the mobile
 * "More" drawer) that can be clicked while a guarded form elsewhere in
 * the dashboard shell holds unsaved changes. Built on `<Link>`'s own
 * supported `onNavigate` prop (Next.js 16), not a hand-rolled `onClick`
 * + modifier-key/target/download check: `onNavigate` already never
 * fires for a modified click (Cmd/Ctrl/Shift/middle-click, which Next
 * itself treats as "open in a new tab" and never intercepts), for
 * `target="_blank"`, for a `download` link, or for an external/
 * cross-origin URL — every one of those already falls straight through
 * to the browser's own native anchor behavior, completely untouched by
 * this component, exactly as they already do for a plain `<Link>`.
 *
 * When rendered with no `DashboardUnsavedChangesProvider` ancestor (a
 * direct-render unit test, or any future caller outside the dashboard
 * shell), `useDashboardUnsavedChangesGuard()` returns null and this
 * behaves exactly like the `<Link>` it replaced — no interception at
 * all, matching `UnsavedChangesScope`'s own established "no ancestor,
 * no-op" convention.
 *
 * When dirty, the navigation is deferred (never cancelled outright):
 * `guard.confirmIfDirty` either runs it immediately (nothing is
 * actually dirty) or opens the one shared confirmation dialog and runs
 * it only if the user explicitly confirms "Leave" — see that function's
 * own doc comment for why nothing here ever clears any scope's own
 * dirty registration itself. `router.push`/`router.replace` (the exact
 * same calls `<Link>` already makes internally for a same-origin,
 * same-tab click) is what actually performs the deferred navigation,
 * so a destination that doesn't exist, errors, or otherwise never
 * mounts behaves exactly as it already would for an ordinary `<Link>`
 * click — this component adds no new failure mode of its own.
 */
export function GuardedNavLink({
  href,
  replace,
  scroll,
  onNavigate,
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
        if (guard) {
          event.preventDefault();
          guard.confirmIfDirty(() => {
            if (replace) router.replace(href, { scroll });
            else router.push(href, { scroll });
          });
        }
        onNavigate?.(event);
      }}
      {...rest}
    />
  );
}
