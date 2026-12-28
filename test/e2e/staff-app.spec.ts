import { test, expect } from "@playwright/test";
import { seedE2EFixtures, cleanupTestData, dbQuery, openSidebarGroup, type TestFixtures } from "./fixtures";
import { injectTestSession } from "../support/e2e-session";

// A. Staff application — session injection (see test/support/e2e-session.ts
// and src/lib/test-mode.ts for why: no real Supabase Auth is available
// locally), dashboard access, sidebar navigation, a real Client create →
// edit → delete cycle through the actual UI/Server Actions, the dashboard
// metric reacting to that, and logout / no-session redirect.

let fixtures: TestFixtures;

test.beforeAll(async () => {
  fixtures = await seedE2EFixtures();
  // Custom Statuses Phase 2B (Final E2E Fixture Sweep) — see
  // activity.spec.ts's own identical comment.
  await dbQuery("customStatusDefinition", "create", {
    data: {
      organizationId: fixtures.orgA.id,
      entityType: "CLIENT",
      key: "lead",
      label: "Lead",
      color: "NEUTRAL",
      position: 0,
      isDefault: true,
      isSystem: true,
    },
  });
});

test.afterAll(async () => {
  await dbQuery("customStatusDefinition", "deleteMany", { where: { organizationId: fixtures.orgA.id } });
  await cleanupTestData(fixtures);
});

test.beforeEach(async ({ context, baseURL }) => {
  await injectTestSession(context, { id: fixtures.owner.id, email: fixtures.owner.email }, baseURL!);
});

test("dashboard opens for an injected staff session", async ({ page }) => {
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/dashboard/);
  await expect(page.getByRole("heading", { name: /dashboard/i })).toBeVisible();
});

test("sidebar shows the product wordmark from the central branding config, not a hardcoded string", async ({ page }) => {
  await page.goto("/dashboard");
  const nav = page.getByRole("navigation", { name: "Primary" });
  await expect(nav.getByText("Aqenra", { exact: true })).toBeVisible();
});

/**
 * Aqenra brand PR 2, updated by the Sky-Blue/Grayscale Theme Redesign
 * V1 — real, browser-computed proof that the active nav item renders
 * the current Light --accent token specifically (literal black, by this
 * redesign's own owner-approved direction), not some other hardcoded
 * color. A computed-style assertion, not a class-name/snapshot check —
 * genuinely fails if the accent token ever silently resolves to the
 * wrong color.
 */
test("sidebar active navigation item uses the Light --accent token color", async ({ page }) => {
  await page.goto("/dashboard");
  const nav = page.getByRole("navigation", { name: "Primary" });
  // Sidebar Information Architecture — /dashboard's own single-destination
  // group renders labeled "Home" (the approved top-level group name), not
  // "Dashboard" (the underlying route's own former link label).
  const activeLink = nav.getByRole("link", { name: "Home" });
  // Sky-Blue/Grayscale Theme Redesign V1 — Light's --accent is now
  // literal black (was the purple rgb(46, 42, 107)).
  await expect(activeLink).toHaveCSS("background-color", "rgb(0, 0, 0)");
});

test("sidebar navigation reaches every staff section", async ({ page }) => {
  // Navigation Regroup Slice 1 — Clients now has a second child
  // (Requests) and Team moved under Settings, so neither is a direct,
  // single-destination top-level link any more; both must be expanded
  // like every other multi-child group below. Projects/Tasks (Work),
  // Invoices (Finance), and Activity (Reports, renamed from Insights)
  // were already inside a collapsible group and are unaffected by this
  // change. `group: null` is unused now but kept as the documented
  // direct-link case, in case a future slice reintroduces one.
  await page.goto("/dashboard");
  const nav = page.getByRole("navigation", { name: "Primary" });

  for (const [label, path, group] of [
    ["Clients", "/clients", "Clients"],
    ["Projects", "/projects", "Work"],
    ["Tasks", "/tasks", "Work"],
    // exact: true -- "Invoices" is otherwise a substring match of the
    // sidebar's own "Recurring Invoices" link (visible to this OWNER
    // fixture, in the same expanded Finance group), which Playwright's
    // default non-exact name matching would also match, tripping strict
    // mode.
    ["Invoices", "/invoices", "Finance"],
    ["Team", "/team", "Settings"],
    ["Activity", "/activity", "Reports"],
  ] as const) {
    if (group) {
      await openSidebarGroup(nav, group);
    }
    await nav.getByRole("link", { name: label, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(path.replace("/", "\\/")));
  }
});

test("Client create → edit → delete works end to end, and the dashboard metric reflects it", async ({ page }) => {
  // Stability Correction F3 (hardening against an observed CI flake, not
  // locally reproduced — see this PR's own body for the full bounded
  // stress-run evidence): this is the single most operation-heavy test in
  // this file — six sequential real navigation/Server-Action/DB round
  // trips in one test — so it is the one most exposed to the *cumulative*
  // effect of constrained CI CPU squeezing the default per-test budget.
  // This raises only this one test's own budget; it does not touch
  // playwright.config.ts's global `timeout`.
  test.setTimeout(60_000);
  await page.goto("/dashboard");
  // Dashboard Redesign — the KPI's own label changed from "Total clients"
  // to "Clients" (locked spec §5A); still unambiguous among the five KPI
  // cards, none of whose other labels (Active projects/Open tasks/
  // Outstanding invoices/Revenue) contain this substring.
  const totalClientsCard = page.getByRole("link", { name: /^clients/i });
  const before = Number((await totalClientsCard.locator("p").nth(1).innerText()).trim());

  // Create.
  await page.goto("/clients/new");
  const clientName = `E2E Test Client ${fixtures.runId}`;
  // exact: true — the Client form's Billing details subsection (Invoice
  // System Slice 1) added a "Billing legal name" field, making the
  // default substring match for "Name" ambiguous.
  await page.getByRole("textbox", { name: "Name", exact: true }).fill(clientName);
  await Promise.all([
    page.waitForResponse((r) => r.url().includes("/clients/new") && r.request().method() === "POST"),
    page.getByRole("button", { name: "Create client" }).click(),
  ]);
  // Creating a Client lands on its Client Profile (/clients/<id>); the list is a separate page.
  await expect(page).toHaveURL(/\/clients\/[0-9a-f-]{36}(\?|$)/);
  await page.goto("/clients");

  const createdRow = page.getByRole("row", { name: new RegExp(clientName) });
  await expect(createdRow).toBeVisible();

  const created = await dbQuery<{ id: string }>("client", "findFirstOrThrow", { where: { name: clientName } });

  try {
    // Dashboard metric increased by exactly one.
    await page.goto("/dashboard");
    const after = Number((await totalClientsCard.locator("p").nth(1).innerText()).trim());
    expect(after).toBe(before + 1);

    // Edit.
    await page.goto("/clients");
    await createdRow.getByRole("link", { name: "Edit" }).click();
    await expect(page).toHaveURL(new RegExp(`/clients/${created.id}/edit`));
    // Stability Correction F3: `toHaveURL` above only proves the client-
    // side URL changed, not that the edit page's own async Server
    // Component (a real Prisma fetch) has finished rendering the form —
    // this explicit checkpoint is the real readiness signal that was
    // previously only implicit inside `.fill()`'s own auto-wait, given a
    // named, generous, bounded timeout under constrained CI CPU.
    const nameField = page.getByRole("textbox", { name: "Name", exact: true });
    await expect(nameField).toBeVisible({ timeout: 15_000 });
    const updatedName = `${clientName} (updated)`;
    await nameField.fill(updatedName);
    await Promise.all([
      page.waitForResponse((r) => r.request().method() === "POST"),
      page.getByRole("button", { name: "Save changes" }).click(),
    ]);
    const updated = await dbQuery<{ name: string }>("client", "findUniqueOrThrow", { where: { id: created.id } });
    expect(updated.name).toBe(updatedName);

    // Delete (real confirmation dialog). Delete lives behind the row's own
    // RowActionMenu ("..." kebab) since Accessibility Improvement A1 (see
    // confirm-dialog.spec.ts's own identical comment) — the trigger must
    // be opened first; its menuitem is then looked up page-scoped (not
    // row-scoped), matching the already-established pattern in
    // confirm-dialog.spec.ts / mobile-row-actions-rollout.spec.ts /
    // row-action-menu-keyboard.spec.ts.
    await page.goto("/clients");
    const updatedRow = page.getByRole("row", { name: new RegExp(updatedName.replace(/[().]/g, "\\$&")) });
    await updatedRow.getByRole("button", { name: `More actions for client ${updatedName}` }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await Promise.all([
      page.waitForResponse((r) => r.request().method() === "POST"),
      dialog.getByRole("button", { name: "Delete" }).click(),
    ]);

    const gone = await dbQuery("client", "findUnique", { where: { id: created.id } });
    expect(gone).toBeNull();

    // Dashboard metric back to its original value.
    await page.goto("/dashboard");
    const restored = Number((await totalClientsCard.locator("p").nth(1).innerText()).trim());
    expect(restored).toBe(before);
  } finally {
    // If an assertion above throws, the client this test created would
    // otherwise survive into afterAll's cleanupTestData — which only
    // targets the originally-seeded fixture IDs — and then block deleting
    // the owning User via Client_userId_fkey's RESTRICT, breaking every
    // later test's seed/cleanup in the same run.
    await dbQuery("client", "deleteMany", { where: { id: created.id } });
  }
});

test("sign out clears the session, and dashboard then redirects to /login", async ({ page }) => {
  await page.goto("/dashboard");
  // Sidebar Account Menu V1 / Mobile Header Compacting — desktop Sign out
  // lives in the sidebar's own account menu, and mobile Sign out lives in
  // MobileNavigation's own More-drawer account section — Header itself no
  // longer carries a standalone Sign-out button at any width (see
  // header-account-cleanup-contract.test.ts for the source-contract
  // coverage, and sidebar-account-menu.spec.ts for mobile's own real-
  // browser coverage of the relocated surface).
  await page.getByRole("button", { name: "Account menu" }).click();
  await page.getByRole("menuitem", { name: "Sign out", exact: true }).click();
  await expect(page).toHaveURL(/\/login/);

  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/login/);
});

test("visiting a protected page with no session redirects to /login", async ({ context, baseURL }) => {
  // A fresh context with no injected session at all.
  const freshContext = await context.browser()!.newContext();
  const freshPage = await freshContext.newPage();
  await freshPage.goto(`${baseURL}/dashboard`);
  await expect(freshPage).toHaveURL(/\/login/);
  await freshContext.close();
});
