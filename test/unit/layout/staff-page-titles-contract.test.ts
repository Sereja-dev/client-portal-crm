import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Staff browser-tab-titles rollout — source-contract proof that every
 * real, user-facing page.tsx under the (dashboard) route tree exports a
 * static `metadata.title` ending in exactly one " — Aqenra" suffix, and
 * that the mapping below matches each page's own source, not merely a
 * copy of the intended implementation. ROUTE_TO_TITLE is built from the
 * actual (dashboard) route tree discovered at test time (via
 * walkPageFiles below), not a hand-maintained guess of which pages
 * exist — so a page added later with no title fails here immediately,
 * rather than silently inheriting the generic root "Aqenra" title the
 * way every page in this route tree did before this change.
 */
const DASHBOARD_ROOT = join(__dirname, "../../../src/app/(dashboard)");

function walkPageFiles(dir: string, base = ""): string[] {
  const entries = readdirSync(dir, { withFileTypes: true });
  const results: string[] = [];
  for (const entry of entries) {
    const relPath = base ? `${base}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      results.push(...walkPageFiles(join(dir, entry.name), relPath));
    } else if (entry.name === "page.tsx") {
      results.push(relPath);
    }
  }
  return results;
}

// Expected title for every real page.tsx under (dashboard), keyed by its
// path relative to that route group (route-group segments like
// "(insights)" are real directory names here, not URL segments — see
// this file's own route-to-title audit for the URL-path distinction).
const ROUTE_TO_TITLE: Record<string, string> = {
  "(insights)/activity/page.tsx": "Activity — Aqenra",
  "(insights)/analytics/page.tsx": "Analytics — Aqenra",
  "(insights)/reports/page.tsx": "Reports — Aqenra",
  "calendar/page.tsx": "Calendar — Aqenra",
  "clients/[id]/edit/page.tsx": "Edit client — Aqenra",
  "clients/[id]/page.tsx": "Client details — Aqenra",
  "clients/import/page.tsx": "Import clients — Aqenra",
  "clients/new/page.tsx": "New client — Aqenra",
  "clients/page.tsx": "Clients — Aqenra",
  "contracts/[id]/edit/page.tsx": "Edit contract — Aqenra",
  "contracts/[id]/page.tsx": "Contract details — Aqenra",
  "contracts/[id]/preview/page.tsx": "Contract preview — Aqenra",
  "contracts/new/page.tsx": "New contract — Aqenra",
  "contracts/page.tsx": "Contracts — Aqenra",
  "dashboard/page.tsx": "Dashboard — Aqenra",
  "documents/accepted/page.tsx": "Accepted documents — Aqenra",
  "files/page.tsx": "Files — Aqenra",
  "finance/page.tsx": "Finance — Aqenra",
  "invoices/[id]/duplicate/page.tsx": "Duplicate invoice — Aqenra",
  "invoices/[id]/edit/page.tsx": "Edit invoice — Aqenra",
  "invoices/new/page.tsx": "New invoice — Aqenra",
  "invoices/page.tsx": "Invoices — Aqenra",
  "leads/[id]/edit/page.tsx": "Edit lead — Aqenra",
  "leads/import/page.tsx": "Import leads — Aqenra",
  "leads/new/page.tsx": "New lead — Aqenra",
  "leads/page.tsx": "Leads — Aqenra",
  "notifications/page.tsx": "Notifications — Aqenra",
  "projects/[id]/edit/page.tsx": "Edit project — Aqenra",
  "projects/[id]/page.tsx": "Project details — Aqenra",
  "projects/new/page.tsx": "New project — Aqenra",
  "projects/page.tsx": "Projects — Aqenra",
  "quotes/[id]/duplicate/page.tsx": "Duplicate quote — Aqenra",
  "quotes/[id]/edit/page.tsx": "Edit quote — Aqenra",
  "quotes/new/page.tsx": "New quote — Aqenra",
  "quotes/page.tsx": "Quotes — Aqenra",
  "recurring-invoices/[id]/edit/page.tsx": "Edit recurring invoice — Aqenra",
  "recurring-invoices/[id]/page.tsx": "Recurring invoice details — Aqenra",
  "recurring-invoices/new/page.tsx": "New recurring invoice — Aqenra",
  "recurring-invoices/page.tsx": "Recurring invoices — Aqenra",
  "requests/[id]/page.tsx": "Request details — Aqenra",
  "requests/page.tsx": "Requests — Aqenra",
  "settings/account/page.tsx": "Account settings — Aqenra",
  "settings/appearance/page.tsx": "Appearance settings — Aqenra",
  "settings/billing/page.tsx": "Billing settings — Aqenra",
  "settings/company/page.tsx": "Company settings — Aqenra",
  "settings/contract-templates/[id]/page.tsx": "Edit contract template — Aqenra",
  "settings/contract-templates/new/page.tsx": "New contract template — Aqenra",
  "settings/contract-templates/page.tsx": "Contract templates — Aqenra",
  "settings/custom-fields/page.tsx": "Custom fields — Aqenra",
  "settings/custom-statuses/page.tsx": "Custom statuses — Aqenra",
  "settings/domain/page.tsx": "Domain settings — Aqenra",
  "settings/industry-presets/[presetKey]/page.tsx": "Industry preset details — Aqenra",
  "settings/industry-presets/page.tsx": "Industry presets — Aqenra",
  "settings/integrations/page.tsx": "Integrations — Aqenra",
  "settings/invoice-templates/[id]/page.tsx": "Edit invoice template — Aqenra",
  "settings/invoice-templates/new/page.tsx": "New invoice template — Aqenra",
  "settings/invoice-templates/page.tsx": "Invoice templates — Aqenra",
  "settings/lead-capture-forms/[id]/page.tsx": "Edit lead capture form — Aqenra",
  "settings/lead-capture-forms/new/page.tsx": "New lead capture form — Aqenra",
  "settings/lead-capture-forms/page.tsx": "Lead capture forms — Aqenra",
  "settings/notifications/page.tsx": "Notification settings — Aqenra",
  "settings/payment/page.tsx": "Payment settings — Aqenra",
  "settings/tags/page.tsx": "Tags — Aqenra",
  "settings/templates/[id]/page.tsx": "Edit quote template — Aqenra",
  "settings/templates/new/page.tsx": "New quote template — Aqenra",
  "settings/templates/page.tsx": "Quote templates — Aqenra",
  "settings/workflow-automations/[id]/page.tsx": "Edit workflow automation — Aqenra",
  "settings/workflow-automations/new/page.tsx": "New workflow automation — Aqenra",
  "settings/workflow-automations/page.tsx": "Workflow automations — Aqenra",
  "tasks/[id]/edit/page.tsx": "Edit task — Aqenra",
  "tasks/new/page.tsx": "New task — Aqenra",
  "tasks/page.tsx": "Tasks — Aqenra",
  "team/page.tsx": "Team — Aqenra",
  "team/permissions/page.tsx": "Roles & permissions — Aqenra",
  "time/[id]/page.tsx": "Time entry — Aqenra",
  "time/new/page.tsx": "Log time — Aqenra",
  "time/page.tsx": "Time — Aqenra",
};

const actualPageFiles = walkPageFiles(DASHBOARD_ROOT).sort();
const expectedPageFiles = Object.keys(ROUTE_TO_TITLE).sort();

describe("Staff route tree — every real page.tsx has exactly one intended title", () => {
  it("the real (dashboard) route tree contains exactly the pages this mapping expects — no page is missing from the mapping, and no mapping entry points at a nonexistent page", () => {
    expect(actualPageFiles).toEqual(expectedPageFiles);
  });

  it.each(Object.entries(ROUTE_TO_TITLE))("%s declares the expected static title, with exactly one '— Aqenra' suffix", (relPath, expectedTitle) => {
    const source = readFileSync(join(DASHBOARD_ROOT, relPath), "utf8");

    expect(source).toMatch(/import\s+type\s*\{\s*Metadata\s*\}\s*from\s*"next"\s*;/);
    expect(source).toMatch(/export\s+const\s+metadata\s*:\s*Metadata\s*=/);

    const titleMatch = source.match(/title:\s*"([^"]*)"/);
    expect(titleMatch, `expected to find a static string title in ${relPath}`).not.toBeNull();
    const actualTitle = titleMatch![1];

    expect(actualTitle).toBe(expectedTitle);

    // Exactly one "— Aqenra" suffix — catches a would-be double-suffix
    // bug like "Clients — Aqenra — Aqenra" as surely as a missing one.
    const suffixCount = (actualTitle.match(/— Aqenra/g) ?? []).length;
    expect(suffixCount).toBe(1);
    expect(actualTitle.endsWith("— Aqenra")).toBe(true);
  });

  it("no title uses generateMetadata or any dynamic/entity-derived expression — every title is a plain static string literal", () => {
    for (const relPath of expectedPageFiles) {
      const source = readFileSync(join(DASHBOARD_ROOT, relPath), "utf8");
      expect(source, `${relPath} unexpectedly uses generateMetadata`).not.toMatch(/generateMetadata/);
      // A template literal or expression inside the title value would
      // never match the plain-double-quote `title: "..."` pattern this
      // suite's own title lookup above already requires, but assert the
      // negative directly too: no `title: \`` backtick form exists.
      expect(source, `${relPath}'s title is not a plain string literal`).not.toMatch(/title:\s*`/);
    }
  });

  it("no two distinct real staff pages share the exact same title", () => {
    const titles = Object.values(ROUTE_TO_TITLE);
    const unique = new Set(titles);
    expect(unique.size).toBe(titles.length);
  });

  it("no title contains a UUID-shaped, email-shaped, or otherwise entity-identifying fragment", () => {
    const uuidPattern = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
    const emailPattern = /[^\s]+@[^\s]+\.[^\s]+/;
    for (const title of Object.values(ROUTE_TO_TITLE)) {
      expect(title).not.toMatch(uuidPattern);
      expect(title).not.toMatch(emailPattern);
    }
  });
});

describe("Other surfaces — unaffected by this change", () => {
  it("the root layout's metadata is unchanged: still the flat siteConfig.name string, no title template introduced", () => {
    const rootLayout = readFileSync(join(__dirname, "../../../src/app/layout.tsx"), "utf8");
    expect(rootLayout).toMatch(/title:\s*siteConfig\.name/);
    expect(rootLayout).not.toMatch(/template\s*:/);
  });

  it("the (dashboard) route group's own layout still declares no metadata of its own", () => {
    const dashboardLayout = readFileSync(join(__dirname, "../../../src/app/(dashboard)/layout.tsx"), "utf8");
    expect(dashboardLayout).not.toMatch(/export\s+const\s+metadata/);
    expect(dashboardLayout).not.toMatch(/generateMetadata/);
  });

  it("Platform Admin's own existing per-page titles are untouched", () => {
    const orgDetail = readFileSync(
      join(__dirname, "../../../src/app/(platform-admin)/platform-admin/organizations/[id]/page.tsx"),
      "utf8",
    );
    expect(orgDetail).toMatch(/title:\s*"Organization — Platform Admin"/);
  });

  it("no (auth) or portal page gained metadata as a side effect of this change", () => {
    function hasMetadata(dir: string): boolean {
      let found = false;
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          found = found || hasMetadata(full);
        } else if (entry.name === "page.tsx") {
          const source = readFileSync(full, "utf8");
          if (/export\s+const\s+metadata/.test(source) || /generateMetadata/.test(source)) {
            found = true;
          }
        }
      }
      return found;
    }
    expect(hasMetadata(join(__dirname, "../../../src/app/(auth)"))).toBe(false);
    expect(hasMetadata(join(__dirname, "../../../src/app/portal"))).toBe(false);
  });
});
