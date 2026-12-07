import { test, expect } from "@playwright/test";
import { seedE2EFixtures, cleanupTestData, type TestFixtures } from "./fixtures";
import { injectTestSession } from "../support/e2e-session";

// Staff browser-tab-titles rollout — representative real-browser proof
// that the resolved <title> actually reaches the browser for a handful
// of pages across every distinct page type (list, detail, create,
// settings), not just that each page's own source contains the right
// string (see test/unit/layout/staff-page-titles-contract.test.ts for
// the exhaustive, all-77-pages source-level coverage this file doesn't
// repeat).

let fixtures: TestFixtures;

test.beforeAll(async () => {
  fixtures = await seedE2EFixtures();
});

test.afterAll(async () => {
  await cleanupTestData(fixtures);
});

test.beforeEach(async ({ context, baseURL }) => {
  await injectTestSession(context, { id: fixtures.owner.id, email: fixtures.owner.email }, baseURL!);
});

test("Dashboard: the browser tab title is 'Dashboard — Aqenra'", async ({ page }) => {
  await page.goto("/dashboard");
  await expect(page).toHaveTitle("Dashboard — Aqenra");
});

test("Clients list: the browser tab title is 'Clients — Aqenra'", async ({ page }) => {
  await page.goto("/clients");
  await expect(page).toHaveTitle("Clients — Aqenra");
});

test("a client detail page (existing fixture): the browser tab title is the generic 'Client details — Aqenra', never the client's own name", async ({
  page,
}) => {
  await page.goto(`/clients/${fixtures.clientA.id}`);
  await expect(page).toHaveTitle("Client details — Aqenra");
  // The negative half of the privacy requirement: the real fixture
  // client's own name must never appear in the title, confirmed against
  // the actual resolved title string, not merely asserted by omission.
  const title = await page.title();
  expect(title).not.toContain(fixtures.clientA.name);
});

test("a settings subsection (Tags): the browser tab title is 'Tags — Aqenra'", async ({ page }) => {
  await page.goto("/settings/tags");
  await expect(page).toHaveTitle("Tags — Aqenra");
});

test("a create page (New client): the browser tab title is 'New client — Aqenra'", async ({ page }) => {
  await page.goto("/clients/new");
  await expect(page).toHaveTitle("New client — Aqenra");
});

test("an edit page (Edit client, existing fixture): the browser tab title is 'Edit client — Aqenra'", async ({ page }) => {
  await page.goto(`/clients/${fixtures.clientA.id}/edit`);
  await expect(page).toHaveTitle("Edit client — Aqenra");
});

// Out-of-scope surfaces, item 15.C: /login needs no session fixture at
// all, so it's genuinely trivial to check here in passing — it must
// still resolve to the plain, unchanged root default, exactly as before
// this change. The client portal and Platform Admin are NOT checked in
// a real browser in this file: both require their own, separate session
// fixtures this spec doesn't already import, and adding new fixture
// infrastructure just for this one negative check would expand this
// task's scope. Those two are instead confirmed by code-level evidence
// only — see this change's own diff containing zero files under
// src/app/(platform-admin)/ or src/app/portal/ — reported as such, not
// claimed as browser-verified.
test("Login (out of scope for this change): the browser tab title remains the plain, unchanged 'Aqenra'", async ({ browser, baseURL }) => {
  // A fresh, un-injected context is required here: this file's own
  // beforeEach injects an owner session for every other test, and an
  // already-authenticated visit to /login redirects straight to
  // /dashboard (confirmed directly — the first version of this test,
  // reusing the shared `page` fixture, actually landed on "Dashboard —
  // Aqenra" instead, catching this correctly rather than silently
  // passing for the wrong reason).
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${baseURL}/login`);
  await expect(page).toHaveTitle("Aqenra");
  await context.close();
});
