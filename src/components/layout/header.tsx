import { switchOrganizationAction } from "@/app/(dashboard)/actions";
import { OrganizationSwitcher } from "@/components/layout/organization-switcher";
import { NotificationBell, type NotificationBellItem } from "@/components/notifications/notification-bell";
import { GlobalSearch } from "@/components/search/global-search";
import { AiAssistantTrigger } from "@/components/ai/ai-assistant-trigger";
import type { OrganizationSwitcherItem } from "@/lib/current-user";

export function Header({
  userId,
  organizations,
  unreadNotificationCount,
  recentNotifications,
  aiAssistantAvailable,
}: {
  /** Global Search Slice B — (dashboard)/layout.tsx's own already-resolved getCurrentMembership() result, threaded through to GlobalSearch's recents feature at zero extra query cost. Never used for anything else here. */
  userId: string;
  organizations: OrganizationSwitcherItem[];
  unreadNotificationCount: number;
  recentNotifications: NotificationBellItem[];
  /** Server-resolved once in (dashboard)/layout.tsx via isAiAssistantAvailable() — see ai-assistant-trigger.tsx's own doc comment for why this is the ONLY AI-related signal this component (or its child) ever receives. */
  aiAssistantAvailable: boolean;
}) {
  const activeOrganizationId = organizations.find((org) => org.isActive)?.organizationId;

  return (
    <header className="border-border-default bg-surface flex flex-wrap items-center justify-between gap-3 border-b px-6 py-4">
      <OrganizationSwitcher organizations={organizations} action={switchOrganizationAction} />
      {/*
        min-w-0 lets this group actually shrink below its content's
        intrinsic width when the header wraps onto its own row on a
        narrow viewport — flex items default to `min-width: auto`, which
        silently blocks a child's `truncate` from ever taking effect.
        Identity/Sign-out no longer live here at any width (see Mobile
        Header Compacting below) — this min-w-0 remains useful for
        GlobalSearch's own responsive sizing.
      */}
      <div className="flex min-w-0 items-center gap-4">
        {/*
          key={activeOrganizationId} forces React to fully unmount and
          remount GlobalSearch (discarding its search state) whenever the
          active organization changes — defense-in-depth alongside the
          search dialog's own modal-blocking (see search-dialog.tsx). No
          new prop/fetch needed: `organizations` (already server-resolved
          in (dashboard)/layout.tsx) already carries the active org's id.
        */}
        <GlobalSearch key={activeOrganizationId} organizationId={activeOrganizationId ?? null} userId={userId} />
        <AiAssistantTrigger available={aiAssistantAvailable} />
        <NotificationBell
          initialUnreadCount={unreadNotificationCount}
          initialNotifications={recentNotifications}
        />
      </div>
    </header>
  );
}
