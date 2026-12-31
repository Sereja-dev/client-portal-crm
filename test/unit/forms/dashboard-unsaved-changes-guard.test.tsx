import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  DashboardUnsavedChangesProvider,
  useDashboardUnsavedChangesGuard,
} from "@/components/forms/dashboard-unsaved-changes-guard";
import { ToastProvider } from "@/components/toast/toast-provider";

/**
 * F1.2D.2D.1 — real-render coverage for `DashboardUnsavedChangesProvider`'s
 * own INITIAL state only, mirroring unsaved-changes-scope.test.tsx's own
 * identical reasoning and identical limitation: `renderToStaticMarkup` is
 * a one-shot render with no event loop, so the interactive registration/
 * confirm/dialog behavior this provider exists for is proven in a real
 * browser instead, by test/e2e/dashboard-unsaved-navigation.spec.ts. What
 * a one-shot render CAN prove here: the guard's own default context value
 * (no ancestor provider = `null`, the same deliberate safe default
 * `UnsavedChangesScope`'s own context already establishes) and that a
 * mounted provider exposes a real, non-null guard to its children.
 *
 * F1.2D.2D.1 independent review §2/§3 — the provider now calls
 * `useToast()` (to give accessible feedback when a navigation is blocked
 * by a pending operation), so it must be rendered under a `ToastProvider`
 * ancestor here exactly as it always is in production
 * (src/app/layout.tsx mounts `ToastProvider` above (dashboard)/layout.tsx,
 * which is in turn above this provider).
 */
function NoGuardProbe() {
  const guard = useDashboardUnsavedChangesGuard();
  return <output data-has-guard={guard !== null} />;
}

describe("useDashboardUnsavedChangesGuard — no ancestor provider", () => {
  it("returns null when rendered with no DashboardUnsavedChangesProvider ancestor — GuardedNavLink's own documented safe default", () => {
    const html = renderToStaticMarkup(<NoGuardProbe />);
    expect(html).toContain('data-has-guard="false"');
  });
});

describe("DashboardUnsavedChangesProvider — initial state", () => {
  it("provides a non-null guard to its children", () => {
    const html = renderToStaticMarkup(
      <ToastProvider>
        <DashboardUnsavedChangesProvider>
          <NoGuardProbe />
        </DashboardUnsavedChangesProvider>
      </ToastProvider>,
    );
    expect(html).toContain('data-has-guard="true"');
  });
});
