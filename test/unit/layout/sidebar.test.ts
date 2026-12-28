import { describe, expect, it, vi } from "vitest";

// Sidebar Account Menu V1 — sidebar.tsx now renders <SidebarAccountMenu>,
// which imports the real signOut() Server Action from actions.ts. That
// file transitively imports sample-data.ts, which imports the
// "server-only" guard package — a module that throws unconditionally
// whenever it's loaded outside Next's own build-time client/server
// bundling (which replaces a "use server" import with a thin remote
// reference instead of the real body). Vitest's plain node environment
// has no such bundling step, so importing sidebar.tsx for its pure
// exported functions (buildSidebarGroups/computeActiveGroupKey/isActive,
// below) would otherwise crash on an unrelated transitive import. This
// test never renders SidebarAccountMenu or calls signOut, so a stub is
// safe and changes nothing about what's actually being tested.
vi.mock("@/app/(dashboard)/actions", () => ({ signOut: vi.fn() }));

import {
  buildSidebarGroups,
  computeActiveGroupKey,
  isActive,
  type SidebarPermissionFlags,
} from "@/components/layout/sidebar";

/**
 * Sidebar Information Architecture — replaces the previous flat-array
 * test suite (Recurring Invoices Phase 2A / Roles Permissions V1) now
 * that buildSidebarLinks() has been replaced by the grouped
 * buildSidebarGroups(). Covers permission gating relocated onto each
 * group's own children, and the two-tier active-group resolution (explicit
 * child membership, then a /settings/* fallback) — see sidebar.tsx's own
 * doc comments for the full reasoning.
 *
 * Navigation Regroup Slice 1 — updated for the approved 8-group structure:
 * Requests moved from the removed "Support" group into Clients; "Insights"
 * renamed "Reports" (Reports promoted first); "Team" folded into Settings
 * as its second child; Billing removed from Finance.
 */

function flags(overrides: Partial<SidebarPermissionFlags> = {}): SidebarPermissionFlags {
  return {
    recurringInvoicesManage: true,
    analyticsView: true,
    reportsView: true,
    ...overrides,
  };
}

function linksOf(groups: ReturnType<typeof buildSidebarGroups>, key: string): string[] {
  return groups.find((g) => g.key === key)!.links.map((l) => l.href);
}

describe("buildSidebarGroups — top-level structure", () => {
  it("1. renders exactly the 8 approved groups, in the approved order", () => {
    const groups = buildSidebarGroups(flags());
    expect(groups.map((g) => g.key)).toEqual([
      "home",
      "sales",
      "clients",
      "work",
      "finance",
      "documents",
      "reports",
      "settings",
    ]);
    expect(groups.map((g) => g.label)).toEqual([
      "Home",
      "Sales",
      "Clients",
      "Work",
      "Finance",
      "Documents",
      "Reports",
      "Settings",
    ]);
  });

  it("2. every group contains exactly the approved children (full flags)", () => {
    const groups = buildSidebarGroups(flags());
    expect(linksOf(groups, "home")).toEqual(["/dashboard"]);
    expect(linksOf(groups, "sales")).toEqual(["/leads", "/quotes"]);
    expect(linksOf(groups, "clients")).toEqual(["/clients", "/requests"]);
    expect(linksOf(groups, "work")).toEqual(["/projects", "/tasks", "/time", "/calendar"]);
    expect(linksOf(groups, "finance")).toEqual(["/finance", "/invoices", "/recurring-invoices"]);
    expect(linksOf(groups, "documents")).toEqual([
      "/contracts",
      "/settings/contract-templates",
      "/files",
      "/documents/accepted",
    ]);
    expect(linksOf(groups, "reports")).toEqual(["/reports", "/analytics", "/activity"]);
    expect(linksOf(groups, "settings")).toEqual(["/settings/notifications", "/team"]);
  });

  it("3. Billing is under neither Finance nor Settings in the primary Sidebar (removed from Finance; reachable via SettingsNav/account menu instead, unchanged)", () => {
    const groups = buildSidebarGroups(flags());
    const allHrefs = groups.flatMap((g) => g.links.map((l) => l.href));
    expect(allHrefs).not.toContain("/settings/billing");
  });

  it("4. Activity is under Reports", () => {
    expect(linksOf(buildSidebarGroups(flags()), "reports")).toContain("/activity");
  });

  it("5. Requests is under Clients, alongside Clients itself; there is no standalone Support group", () => {
    const groups = buildSidebarGroups(flags());
    expect(linksOf(groups, "clients")).toEqual(["/clients", "/requests"]);
    expect(groups.some((g) => g.key === "support")).toBe(false);
  });

  it("Team is under Settings, alongside the existing Settings destination; there is no standalone Team group", () => {
    const groups = buildSidebarGroups(flags());
    expect(linksOf(groups, "settings")).toEqual(["/settings/notifications", "/team"]);
    expect(groups.some((g) => g.key === "team")).toBe(false);
  });

  it("Recurring Invoices' label is 'Recurring' (href and gate unchanged)", () => {
    const groups = buildSidebarGroups(flags());
    const finance = groups.find((g) => g.key === "finance")!;
    const recurring = finance.links.find((l) => l.href === "/recurring-invoices");
    expect(recurring?.label).toBe("Recurring");
  });

  it("6. Contracts is under Documents, as the first of its four approved children", () => {
    const documents = linksOf(buildSidebarGroups(flags()), "documents");
    expect(documents[0]).toBe("/contracts");
    expect(documents).toEqual(["/contracts", "/settings/contract-templates", "/files", "/documents/accepted"]);
  });

  it("7. Quote Templates (/settings/templates) is never duplicated into Documents (or anywhere else in the primary sidebar) — only Contract Templates (/settings/contract-templates) is", () => {
    const groups = buildSidebarGroups(flags());
    const allHrefs = groups.flatMap((g) => g.links.map((l) => l.href));
    expect(allHrefs).not.toContain("/settings/templates");
    expect(allHrefs).toContain("/settings/contract-templates");
  });

  it("Documents Slice D — Contract Templates is under Documents, not Settings (dual discoverability, mirroring Billing's own identical Finance-ownership precedent)", () => {
    const groups = buildSidebarGroups(flags());
    expect(linksOf(groups, "documents")).toContain("/settings/contract-templates");
    expect(linksOf(groups, "settings")).not.toContain("/settings/contract-templates");
  });

  it("Documents Slice D — Files and Accepted documents are under Documents", () => {
    const documents = linksOf(buildSidebarGroups(flags()), "documents");
    expect(documents).toContain("/files");
    expect(documents).toContain("/documents/accepted");
  });

  it("8. Calendar is under Work", () => {
    expect(linksOf(buildSidebarGroups(flags()), "work")).toContain("/calendar");
  });
});

describe("buildSidebarGroups — permission gating (relocated, not changed)", () => {
  it("9. recurringInvoicesManage: false removes only Recurring from Finance; Overview/Invoices remain", () => {
    const groups = buildSidebarGroups(flags({ recurringInvoicesManage: false }));
    expect(linksOf(groups, "finance")).toEqual(["/finance", "/invoices"]);
  });

  it("10. analyticsView: false removes only Analytics from Reports; Reports/Activity remain", () => {
    const groups = buildSidebarGroups(flags({ analyticsView: false }));
    expect(linksOf(groups, "reports")).toEqual(["/reports", "/activity"]);
  });

  it("11. reportsView: false removes only the Reports child from Reports, independently of analyticsView", () => {
    const groups = buildSidebarGroups(flags({ analyticsView: true, reportsView: false }));
    expect(linksOf(groups, "reports")).toEqual(["/analytics", "/activity"]);
  });

  it("both analyticsView and reportsView false: Reports degrades to Activity alone, never disappears (Activity is never gated)", () => {
    const groups = buildSidebarGroups(flags({ analyticsView: false, reportsView: false }));
    expect(linksOf(groups, "reports")).toEqual(["/activity"]);
  });

  it("no group is ever affected by a flag that isn't its own", () => {
    const allFalse = buildSidebarGroups(flags({ recurringInvoicesManage: false, analyticsView: false, reportsView: false }));
    const allTrue = buildSidebarGroups(flags());
    for (const key of ["home", "sales", "clients", "work", "documents", "settings"]) {
      expect(linksOf(allFalse, key)).toEqual(linksOf(allTrue, key));
    }
  });
});

describe("computeActiveGroupKey — parent/child active-state resolution", () => {
  const groups = buildSidebarGroups(flags());

  it("12. an active child makes its parent group active", () => {
    expect(computeActiveGroupKey("/invoices", groups)).toBe("finance");
    expect(computeActiveGroupKey("/leads", groups)).toBe("sales");
    expect(computeActiveGroupKey("/activity", groups)).toBe("reports");
  });

  it("13. nested/detail routes resolve to the correct group via existing prefix semantics, and the correct child stays individually active", () => {
    expect(computeActiveGroupKey("/invoices/123/edit", groups)).toBe("finance");
    expect(isActive("/invoices/123/edit", "/invoices")).toBe(true);
    expect(isActive("/invoices/123/edit", "/recurring-invoices")).toBe(false);
    expect(isActive("/invoices/123/edit", "/settings/billing")).toBe(false);
  });

  it("14. /settings/company activates Settings via the /settings/* fallback (no explicit child owns it)", () => {
    expect(computeActiveGroupKey("/settings/company", groups)).toBe("settings");
    expect(computeActiveGroupKey("/settings/domain", groups)).toBe("settings");
  });

  it("15. /settings/billing activates Settings via the /settings/* fallback — Billing is no longer an explicit Finance child, so it no longer short-circuits the fallback the way Billing used to", () => {
    expect(computeActiveGroupKey("/settings/billing", groups)).toBe("settings");
    expect(computeActiveGroupKey("/settings/billing/history", groups)).toBe("settings");
    expect(computeActiveGroupKey("/settings/billing", groups)).not.toBe("finance");
  });

  it("/settings/notifications activates Settings via its own explicit child, not the fallback", () => {
    expect(computeActiveGroupKey("/settings/notifications", groups)).toBe("settings");
  });

  it("/team and /team/permissions both activate Settings via Team's new explicit child membership there (never a standalone Team group)", () => {
    expect(computeActiveGroupKey("/team", groups)).toBe("settings");
    expect(computeActiveGroupKey("/team/permissions", groups)).toBe("settings");
  });

  it("/requests activates Clients, never a Support group (which no longer exists)", () => {
    expect(computeActiveGroupKey("/requests", groups)).toBe("clients");
  });

  it("an unrecognized path activates no group", () => {
    expect(computeActiveGroupKey("/some-unrelated-path", groups)).toBeNull();
  });

  it("never resolves two groups at once for the same path — exactly one key or null", () => {
    for (const path of ["/dashboard", "/invoices", "/settings/billing", "/settings/company", "/activity", "/team", "/team/permissions", "/requests", "/nope"]) {
      const result = computeActiveGroupKey(path, groups);
      expect(result === null || typeof result === "string").toBe(true);
    }
  });

  // Documents Slice D — active-state ownership for the new Documents IA.
  it("16. /contracts activates Documents", () => {
    expect(computeActiveGroupKey("/contracts", groups)).toBe("documents");
    expect(computeActiveGroupKey("/contracts/123", groups)).toBe("documents");
  });

  it("17. /settings/contract-templates activates Documents, never Settings, even though its path prefix is /settings/ — mirrors Billing's own identical Finance-ownership precedent", () => {
    expect(computeActiveGroupKey("/settings/contract-templates", groups)).toBe("documents");
    expect(computeActiveGroupKey("/settings/contract-templates/new", groups)).toBe("documents");
    expect(computeActiveGroupKey("/settings/contract-templates/123", groups)).toBe("documents");
  });

  it("18. /files activates Documents", () => {
    expect(computeActiveGroupKey("/files", groups)).toBe("documents");
  });

  it("19. /documents/accepted activates Documents", () => {
    expect(computeActiveGroupKey("/documents/accepted", groups)).toBe("documents");
  });

  it("never resolves both Documents and Settings at once for /settings/contract-templates — exactly one key", () => {
    const result = computeActiveGroupKey("/settings/contract-templates", groups);
    expect(result).toBe("documents");
    expect(result).not.toBe("settings");
  });
});

describe("isActive", () => {
  it("matches the exact path and any nested subpath, never an unrelated sibling prefix", () => {
    expect(isActive("/invoices", "/invoices")).toBe(true);
    expect(isActive("/invoices/123", "/invoices")).toBe(true);
    expect(isActive("/invoices-archive", "/invoices")).toBe(false);
  });
});
