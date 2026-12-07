import { test, expect, type BrowserContext } from "@playwright/test";
import { seedE2EFixtures, cleanupTestData, type TestFixtures } from "./fixtures";
import { injectTestSession } from "../support/e2e-session";

/**
 * Root 404 guest navigation fix. src/app/not-found.tsx is the only 404
 * boundary a genuinely unauthenticated guest can ever reach (see that
 * file's own doc comment for why: every route group with its own
 * not-found.tsx also auth-gates its whole layout first), and it is also
 * the fallback for Client Portal and most of Platform Admin, since neither
 * has its own top-level not-found. It used to always link to "/dashboard"
 * regardless of who hit it; it now always links to "/" regardless of who
 * hits it — one shared, identity-independent action, not a per-identity
 * decision, since the page performs no auth/DB lookup of any kind. This
 * spec proves that is genuinely true across a representative identity
 * range (none, staff, Client Portal, and an identity with no backing row
 * at all), not just for an unauthenticated guest.
 *
 * The (dashboard)-scoped and Platform Admin organization-scoped not-found
 * boundaries are untouched by this change and already have their own
 * coverage (test/e2e/dashboard-navigation-hardening.spec.ts,
 * test/e2e/platform-admin-organizations.spec.ts) — not repeated here.
 */

const NONEXISTENT_PATH = "/this-page-genuinely-does-not-exist-404-nav-fix";

let fixtures: TestFixtures;

async function expectGoHomeOnly(page: import("@playwright/test").Page): Promise<void> {
  await expect(page.getByText("Page not found")).toBeVisible();
  const homeLink = page.getByRole("link", { name: "Go to home" });
  await expect(homeLink).toBeVisible();
  await expect(homeLink).toHaveAttribute("href", "/");
  await expect(page.getByRole("link", { name: "Go to dashboard" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Go to portal" })).toHaveCount(0);
}

async function actAsStaff(context: BrowserContext, baseURL: string, user: { id: string; email: string }, organizationId: string): Promise<void> {
  await context.clearCookies();
  await injectTestSession(context, user, baseURL);
  await context.addCookies([
    {
      name: "active_organization_id",
      value: organizationId,
      domain: new URL(baseURL).hostname,
      path: "/",
      httpOnly: true,
      secure: false,
      sameSite: "Lax",
    },
  ]);
}

test.describe("Root 404 — identity-independent 'Go to home' navigation", () => {
  test.beforeAll(async () => {
    fixtures = await seedE2EFixtures();
  });

  test.afterAll(async () => {
    await cleanupTestData(fixtures);
  });

  test("an unauthenticated guest sees 'Go to home' linking to /", async ({ context, page }) => {
    await context.clearCookies();
    await page.goto(NONEXISTENT_PATH);
    await expectGoHomeOnly(page);
  });

  test("an authenticated staff member (has a Membership) also sees 'Go to home', not Dashboard", async ({ context, page, baseURL }) => {
    await actAsStaff(context, baseURL!, fixtures.owner, fixtures.orgA.id);
    await page.goto(NONEXISTENT_PATH);
    await expectGoHomeOnly(page);
  });

  test("an authenticated Client Portal user also sees 'Go to home', not Portal", async ({ context, page, baseURL }) => {
    await context.clearCookies();
    await injectTestSession(context, fixtures.portalUser, baseURL!);
    await page.goto(NONEXISTENT_PATH);
    await expectGoHomeOnly(page);
  });

  test("an identity with no real User/Membership/PortalUser row (e.g. a non-UUID id, as Platform Admin's own allowlist-only identity uses) renders the same 'Go to home' with no lookup to fail", async ({ context, page, baseURL }) => {
    // Deliberately mirrors platform-admin-organizations.spec.ts's own
    // asAdmin() identity shape (a non-UUID id — Platform Admin status is
    // authorized purely via its email allowlist, independent of any
    // Membership row). An earlier version of this page queried Membership/
    // PortalUser here and this exact identity shape made that query throw;
    // the current page makes no such query, so there is nothing to fail.
    await context.clearCookies();
    await injectTestSession(context, { id: "e2e-root-404-non-uuid-identity", email: "e2e-root-404-non-uuid-identity@example.com" }, baseURL!);
    await page.goto(NONEXISTENT_PATH);
    await expectGoHomeOnly(page);
  });

  test("login and signup routing are unaffected", async ({ context, page }) => {
    await context.clearCookies();
    await page.goto("/login");
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByText("Page not found")).toHaveCount(0);

    await page.goto("/signup");
    await expect(page).toHaveURL(/\/signup$/);
    await expect(page.getByText("Page not found")).toHaveCount(0);
  });
});
