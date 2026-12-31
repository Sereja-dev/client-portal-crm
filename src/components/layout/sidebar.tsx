"use client";

import { usePathname } from "next/navigation";
import { siteConfig } from "@/config/site";
import { SidebarAccountMenu } from "@/components/layout/sidebar-account-menu";
import { GuardedNavLink } from "@/components/forms/guarded-nav-link";
import {
  HomeIcon,
  SalesIcon,
  ClientsIcon,
  WorkIcon,
  FinanceIcon,
  DocumentsIcon,
  InsightsIcon,
  SettingsGroupIcon,
  ChevronDownIcon,
  type IconProps,
} from "@/components/ui/icons";

/**
 * Sidebar Information Architecture (read-only audit, then this narrow
 * implementation). Replaces the previous flat 18-item list with the
 * Product-approved 10-group structure. Presentation only — no route, no
 * permission semantics, no Server Action changed anywhere in this file or
 * by it.
 *
 * `visible` is the exact same per-link gating BASE_LINKS/TRAILING_LINKS
 * used before (Recurring Invoices/Analytics/Reports), just relocated onto
 * each group's own child entry — never a new role check, never a second,
 * independent authorization decision. Every gated route's own page/Server
 * Action still independently re-verifies the same permission server-side,
 * unchanged; hiding a link here remains discoverability only.
 *
 * Navigation Regroup Slice 1 (primary navigation only — the Settings page's
 * own 17-item flat row is a separate, later slice). Approved changes from
 * the prior 10-group structure, each presentation-only — no route, gate, or
 * Server Action touched by any of them:
 *  - Requests moves from its own standalone "Support" group into Clients;
 *    Support no longer exists as a group.
 *  - "Insights" is renamed "Reports", with its own Reports child promoted
 *    first (Reports, Analytics, Activity) — same three routes, same gates.
 *  - "Team" is no longer a standalone top-level group; it becomes Settings'
 *    second child, alongside the existing Settings destination. /team's own
 *    nested /team/permissions page is unaffected (unlinked from the primary
 *    Sidebar before this change too, and still reachable only from inside
 *    /team itself) — see isActive's own prefix semantics for why it still
 *    correctly resolves Settings as /team/permissions' active group.
 *  - Billing is removed from Finance. It remains reachable via SettingsNav
 *    and the account menu (both unchanged); visiting /settings/billing now
 *    activates Settings via computeActiveGroupKey's existing /settings/*
 *    fallback, the same tier every other un-cross-linked /settings/* page
 *    already uses — not a new mechanism.
 *  - Recurring Invoices' own Sidebar label shortens to "Recurring" (href
 *    and its recurringInvoicesManage gate are both unchanged).
 *  - Documents (Contracts, Contract Templates, Files, Accepted documents)
 *    is unchanged — both cross-linked items are explicitly preserved.
 */
type SidebarChildLink = {
  href: string;
  label: string;
  visible?: (flags: SidebarPermissionFlags) => boolean;
};

type SidebarGroupSource = {
  key: string;
  /** Rendered as this group's own top-level label — including for a
   * single-destination group, where it replaces the one child's own
   * label (e.g. "Documents", not "Contracts") so the user still perceives
   * the approved top-level work area, not the underlying route's name. */
  label: string;
  icon: (props: IconProps) => React.ReactElement;
  children: SidebarChildLink[];
};

const GROUP_SOURCE: readonly SidebarGroupSource[] = [
  { key: "home", label: "Home", icon: HomeIcon, children: [{ href: "/dashboard", label: "Dashboard" }] },
  {
    key: "sales",
    label: "Sales",
    icon: SalesIcon,
    children: [
      { href: "/leads", label: "Leads" },
      { href: "/quotes", label: "Quotes" },
    ],
  },
  {
    key: "clients",
    label: "Clients",
    icon: ClientsIcon,
    children: [
      { href: "/clients", label: "Clients" },
      // Navigation Regroup Slice 1 — moved here from the now-removed
      // standalone "Support" group; same route, same unconditional
      // visibility, no new permission.
      { href: "/requests", label: "Requests" },
    ],
  },
  {
    key: "work",
    label: "Work",
    icon: WorkIcon,
    children: [
      { href: "/projects", label: "Projects" },
      { href: "/tasks", label: "Tasks" },
      { href: "/time", label: "Time" },
      // Calendar V1 (locked architecture §1) — visible to every Staff role,
      // never gated, same as before this restructure; Work is the more
      // precise semantic fit than Home (see the read-only audit's own §H).
      { href: "/calendar", label: "Calendar" },
    ],
  },
  {
    key: "finance",
    label: "Finance",
    icon: FinanceIcon,
    children: [
      // Finance Overview V1 (Sub-block A) — the first Finance destination,
      // same unconditional visibility as Invoices (no new permission).
      { href: "/finance", label: "Overview" },
      { href: "/invoices", label: "Invoices" },
      // Recurring Invoices Phase 2A — same recurringInvoicesManage gate as
      // before, just relocated from a standalone conditional array entry
      // onto this group's own child list. Navigation Regroup Slice 1
      // shortens the label to "Recurring" — href and gate unchanged.
      { href: "/recurring-invoices", label: "Recurring", visible: (f) => f.recurringInvoicesManage },
      // Navigation Regroup Slice 1 — Billing removed from this group (it
      // remains reachable via SettingsNav and the account menu, both
      // unchanged; see this file's own top-level doc comment).
    ],
  },
  {
    key: "documents",
    label: "Documents",
    icon: DocumentsIcon,
    // Documents Slice D — expanded from the single-destination Contracts
    // link into the full approved Documents IA. Quote Templates stays
    // excluded (locked spec §2, unchanged) — it remains a Settings-only
    // page (/settings/templates), never duplicated here.
    //
    // Contract Templates (/settings/contract-templates) is deliberately
    // listed here as an explicit child, even though its page physically
    // lives under /settings/ — this is the exact same dual-discoverability
    // mechanism Billing (/settings/billing) already establishes under
    // Finance above: computeActiveGroupKey() resolves a path via the
    // FIRST group whose own explicit children match, and Documents is
    // checked before the bare /settings/* Settings fallback, so this
    // route's primary Sidebar ownership is Documents, never Settings —
    // deterministically, by construction, never both at once. The
    // Settings in-section nav (src/components/settings/settings-nav.tsx)
    // still independently lists Contract Templates too, completely
    // unchanged — "dual discoverability, never an either/or," mirroring
    // Billing's own identical precedent exactly. No second page, no
    // redirect, no duplicated management route.
    children: [
      { href: "/contracts", label: "Contracts" },
      { href: "/settings/contract-templates", label: "Contract Templates" },
      { href: "/files", label: "Files" },
      { href: "/documents/accepted", label: "Accepted documents" },
    ],
  },
  {
    // Navigation Regroup Slice 1 — renamed from "insights"/"Insights" to
    // "reports"/"Reports"; same three routes and gates, Reports itself
    // promoted to first child (previously Analytics, Reports, Activity).
    key: "reports",
    label: "Reports",
    icon: InsightsIcon,
    children: [
      { href: "/reports", label: "Reports", visible: (f) => f.reportsView },
      { href: "/analytics", label: "Analytics", visible: (f) => f.analyticsView },
      // Activity placement (read-only audit §J): a cross-object audit
      // feed, not a daily-use work destination — grouped with Analytics/
      // Reports, matching the existing PermissionGroup catalog's own
      // independent "Insights" bucket for ANALYTICS_VIEW/REPORTS_VIEW
      // (src/lib/permissions/catalog.ts). Never gated itself — same
      // unconditional visibility as before this restructure.
      { href: "/activity", label: "Activity" },
    ],
  },
  {
    key: "settings",
    label: "Settings",
    icon: SettingsGroupIcon,
    children: [
      // Unchanged destination (/settings/notifications) — SettingsNav
      // remains the real in-section nav for every other /settings/* page.
      { href: "/settings/notifications", label: "Settings" },
      // Navigation Regroup Slice 1 — Team is no longer a standalone
      // top-level group; it moves here as Settings' second child. Same
      // route, same unconditional visibility. /team/permissions has no
      // Sidebar entry of its own (unchanged from before this slice) but
      // still resolves to this same Settings group via isActive's
      // existing "/team" + "/" prefix match.
      { href: "/team", label: "Team" },
    ],
  },
];

export type SidebarPermissionFlags = {
  recurringInvoicesManage: boolean;
  analyticsView: boolean;
  reportsView: boolean;
};

export type SidebarNavGroup = {
  key: string;
  label: string;
  icon: (props: IconProps) => React.ReactElement;
  links: { href: string; label: string }[];
};

/**
 * Exported as a pure function for direct unit testing, same reasoning the
 * previous flat buildSidebarLinks() already established: Sidebar itself
 * calls next/navigation's usePathname(), which throws under
 * renderToStaticMarkup, so the actual group/gating shape lives here,
 * independent of the component that consumes it. A group whose every
 * child is hidden by permission (there is no such group in the current
 * approved mapping, but Insights can shrink to Activity alone) is never
 * dropped entirely unless truly empty — filtered out only when `links`
 * would be empty.
 */
export function buildSidebarGroups(flags: SidebarPermissionFlags): SidebarNavGroup[] {
  return GROUP_SOURCE.map((group) => ({
    key: group.key,
    label: group.label,
    icon: group.icon,
    links: group.children.filter((child) => !child.visible || child.visible(flags)),
  })).filter((group) => group.links.length > 0);
}

export function isActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * Exactly one active group per pathname, in two tiers:
 *
 *   1. A pathname matching one of a group's own explicitly configured
 *      child hrefs (via isActive's existing prefix rule) always wins —
 *      this is what makes /settings/billing resolve to Finance, never
 *      Settings, even though its literal path prefix is /settings/
 *      (locked spec §7's own explicit requirement).
 *   2. Only if no group's explicit children matched at all, a bare
 *      /settings/* fallback resolves to the Settings group — every other
 *      /settings/* subpage (Company, Payment, Domain, Custom Fields, ...)
 *      has no explicit primary-sidebar entry of its own (SettingsNav is
 *      its real in-section nav), so Settings remains the correct default
 *      owner of the whole family except what's been explicitly carved
 *      out (Billing).
 *
 * Never both at once — this function always returns a single key or
 * null, by construction, so a group's own "active" treatment and
 * Settings' own "active" treatment can never both be true for the same
 * render.
 */
export function computeActiveGroupKey(pathname: string, groups: SidebarNavGroup[]): string | null {
  for (const group of groups) {
    if (group.links.some((link) => isActive(pathname, link.href))) {
      return group.key;
    }
  }
  if (pathname === "/settings" || pathname.startsWith("/settings/")) {
    return "settings";
  }
  return null;
}

const TOP_LEVEL_ROW_BASE =
  "flex items-center gap-2.5 rounded-md px-3 py-2 text-sm font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2";
const CHILD_ROW_BASE =
  "block rounded-md px-3 py-1.5 text-sm font-normal transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2";

/**
 * Visual Design Improvement V3 — a subtle left accent bar, added ONLY to
 * the actual active DESTINATION row (both link types that call this
 * function: the single-destination top-level Link, and a multi-item
 * group's own active child Link). The softer group/parent summary
 * treatment below (`groupActive ? "bg-[var(--selected)] text-accent" :
 * ...`) is a completely separate, untouched className expression — it
 * never calls this function, so it can never pick up the new bar.
 *
 * `border-l-2` is present on BOTH branches (transparent when inactive)
 * so the 2px border never shifts a row's own content width between
 * active and inactive — only its color changes, never its layout.
 * text-inverse (white in both Light and Dark — see globals.css's own
 * Dark SEMANTIC comment: "text on a vivid solid fill", the same role
 * button.tsx's danger variant already uses this exact token for) reads
 * clearly against the row's own solid bg-accent fill; --accent itself
 * would be invisible against its own identical background. The existing
 * background/text/aria-current active treatment is completely
 * unchanged — this is purely an additional cue, never the only one.
 *
 * Sidebar hover visibility fix — the inactive branch's hover background
 * is the dedicated --sidebar-hover token (globals.css), not the shared
 * --hover every other hover-able control in the app uses: in Light,
 * --hover (#FAFAFA) is lighter than this Sidebar's own background
 * (--surface-recessed, #F5F5F5), so a hovered row was barely
 * distinguishable from the resting sidebar — reported by the owner on
 * Clients, and on Finance/Invoices (the group summary below shares the
 * same fix). --sidebar-hover is a visibly darker neutral gray in Light,
 * scoped to this one component so the 70+ other --hover consumers
 * elsewhere in the app are untouched; in Dark it is byte-identical to
 * --hover (Dark was never reported as an issue).
 */
function activeLinkClasses(active: boolean): string {
  return active
    ? "border-l-2 border-text-inverse bg-accent text-white"
    : "border-l-2 border-transparent text-text-secondary hover:bg-[var(--sidebar-hover)]";
}

export function Sidebar({
  disablePrefetch = false,
  permissions,
  name,
  email,
}: {
  disablePrefetch?: boolean;
  permissions: SidebarPermissionFlags;
  /** Sidebar Account Menu V1 — both already resolved in (dashboard)/layout.tsx (getVerifiedAuthUser()/getCurrentMembership()), never a new query. Rendered only at `md` and up, via SidebarAccountMenu's own footer below — mobile's identity/Sign out stays exactly where it already is, in Header. */
  name: string;
  email: string;
}) {
  const pathname = usePathname();
  const groups = buildSidebarGroups(permissions);
  const activeGroupKey = computeActiveGroupKey(pathname, groups);

  return (
    <nav
      aria-label="Primary"
      // Mobile Navigation Foundation (Mobile Improvement Slice A) —
      // below `md` this <nav> is now `hidden` entirely, replaced by
      // MobileNavigation's own bottom nav + More drawer
      // ((dashboard)/layout.tsx). Every class below `md:` here (the
      // previous horizontal-scroll strip's own layout) is now dead
      // weight — left untouched rather than pruned, since this
      // component's own desktop (`md:` and up) behavior must stay
      // byte-for-byte unchanged, and removing unused-but-harmless
      // classes is out of this slice's scope.
      //
      // Sidebar Account Menu V1 — `md:sticky md:top-0 md:h-screen` gives
      // this nav an explicit, viewport-pinned height at `md` and up (it
      // had none before: the whole page simply scrolled together as one
      // block). This is what lets the group list scroll independently
      // inside its own wrapper below while SidebarAccountMenu stays
      // visually pinned at the bottom — self-contained in this one
      // component, no change to (dashboard)/layout.tsx's own outer
      // flex/height structure required.
      className="border-border-default bg-surface-recessed hidden shrink-0 gap-1 overflow-x-auto border-b p-3 md:sticky md:top-0 md:flex md:h-screen md:w-56 md:flex-col md:gap-0.5 md:overflow-x-visible md:border-r md:border-b-0 md:p-4"
    >
      <span className="text-text-primary hidden px-2 pb-4 text-lg font-semibold tracking-tight md:block">
        {siteConfig.name}
      </span>
      {/*
        Sidebar Account Menu V1 — `min-h-0` matters exactly the way this
        app's own `min-w-0` comments already explain for the horizontal
        case (see header.tsx/layout.tsx): a flex child's default
        `min-height: auto` refuses to shrink below its own content's
        intrinsic height, which would silently prevent `overflow-y-auto`
        below from ever actually engaging. `flex-1` lets this wrapper
        claim all space the nav's fixed-height header/footer siblings
        don't need.
      */}
      <div className="min-h-0 flex-1 overflow-y-auto">
      {groups.map((group) => {
        const groupActive = group.key === activeGroupKey;
        const Icon = group.icon;

        // Single-destination group (locked spec §6): a direct top-level
        // link, labeled with the GROUP's own name (not the one child's
        // label), so the user still perceives the approved top-level work
        // area — never an awkward one-item dropdown. The same rule
        // (links.length === 1) also covers Insights degrading to just
        // Activity when Analytics/Reports are both permission-hidden.
        if (group.links.length === 1) {
          const link = group.links[0];
          return (
            <GuardedNavLink
              key={group.key}
              href={link.href}
              aria-current={groupActive ? "page" : undefined}
              prefetch={disablePrefetch ? false : undefined}
              className={`${TOP_LEVEL_ROW_BASE} whitespace-nowrap ${activeLinkClasses(groupActive)}`}
            >
              <Icon className="h-4 w-4 shrink-0" />
              <span>{group.label}</span>
            </GuardedNavLink>
          );
        }

        return (
          <div key={group.key} className="shrink-0 md:shrink">
            {/*
              Group-active treatment (locked spec §7/§9): a subtler wash
              (--selected/--accent-subtle, already documented in
              globals.css as "future selected-row wash") distinct from a
              real active LINK's solid bg-accent — this summary is never
              itself a navigable destination, only the section a real
              active child currently lives in. `open` is a plain derived
              boolean, never custom toggle state: React only re-syncs the
              DOM `open` attribute when this value itself changes between
              renders (i.e. when navigation actually changes which group
              is active), so a user's own manual expand/collapse within
              the same route is never fought (locked spec §5's own
              "avoid a state model that fights native <details> behavior").
              flex/flex-row on mobile puts the summary and (when open) its
              children side by side in the nav's own horizontal scroll
              row; md:block reverts to <details>'s own normal stacked
              layout on desktop.
            */}
            <details open={groupActive} className="group flex flex-row items-center gap-0.5 md:block">
              {/* Sidebar hover visibility fix — see activeLinkClasses's own
                  header comment: the inactive branch here uses the same
                  dedicated --sidebar-hover token (globals.css), not the
                  shared --hover, for the same reason (e.g. hovering
                  Finance while it is not the active group). */}
              <summary
                className={`${TOP_LEVEL_ROW_BASE} cursor-pointer list-none whitespace-nowrap [&::-webkit-details-marker]:hidden ${
                  groupActive ? "bg-[var(--selected)] text-accent" : "text-text-secondary hover:bg-[var(--sidebar-hover)]"
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="flex-1">{group.label}</span>
                <ChevronDownIcon className="h-3.5 w-3.5 shrink-0 transition-transform group-open:rotate-180" />
              </summary>
              {/*
                Desktop (md:): a normal in-flow vertical accordion — the
                child list simply pushes subsequent groups down, indented
                under its own group label, exactly like every other native
                <details> expansion (md:flex-col).
                Mobile (below md:): the primary nav is one horizontally-
                scrolling row (unchanged). Deliberately NOT an absolutely-
                positioned dropdown here — this <nav> already sets
                overflow-x-auto, and per the CSS overflow spec a non-
                visible overflow-x forces overflow-y to compute as
                non-visible too, so an absolute/floating panel nested
                inside it risks being silently clipped rather than shown.
                Instead, an open group's children simply become a few more
                pill items in the SAME horizontal scroll row, immediately
                after their own group's summary (flex-row, no wrapping) —
                genuinely "compact native disclosure... usable on touch"
                (locked spec §11), never a floating panel, never several
                screens tall, and immune to the clipping risk above.
              */}
              <div className="flex flex-row flex-nowrap gap-0.5 md:flex-col md:gap-0.5 md:pl-6">
                {group.links.map((link) => {
                  const childActive = isActive(pathname, link.href);
                  return (
                    <GuardedNavLink
                      key={link.href}
                      href={link.href}
                      aria-current={childActive ? "page" : undefined}
                      prefetch={disablePrefetch ? false : undefined}
                      className={`${CHILD_ROW_BASE} whitespace-nowrap ${activeLinkClasses(childActive)}`}
                    >
                      {link.label}
                    </GuardedNavLink>
                  );
                })}
              </div>
            </details>
          </div>
        );
      })}
      </div>
      <SidebarAccountMenu name={name} email={email} />
    </nav>
  );
}
