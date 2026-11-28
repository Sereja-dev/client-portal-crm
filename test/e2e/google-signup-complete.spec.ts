import { randomUUID } from "node:crypto";
import { test, expect } from "@playwright/test";
import { dbQuery } from "./fixtures";
import { injectTestSession } from "../support/e2e-session";
import { testEmail } from "../support/run-id";
import { TEST_EMAIL_DOMAIN } from "../support/env";

/**
 * Google staff sign-up completion screen (/signup/complete) — a real
 * browser session, a real form submission, against the real isolated
 * (PGlite-backed) test database. The identity itself is injected directly
 * via TEST_MODE's own x_e2e_test_user cookie (the same mechanism every
 * other E2E spec in this suite already uses to simulate "already
 * authenticated") rather than a real Google OAuth round trip — this app's
 * TEST_MODE Supabase stub has no signInWithOAuth()/
 * exchangeCodeForSession() implementation, so the /auth/callback route
 * itself is NOT exercised here. What this DOES prove, for real: the part
 * of the Google flow this app's own code actually implements — a brand-
 * new identity with no Prisma User/Organization row yet lands on this
 * exact page, fills in a workspace name, and a real Organization/OWNER
 * Membership/Free Subscription is created and the browser ends up on
 * /dashboard. The OAuth hop itself remains unverified against a real
 * Google/Supabase project — see the implementation report.
 */

function newIdentity() {
  const id = randomUUID();
  const email = testEmail(`google-e2e-${id.slice(0, 8)}`, TEST_EMAIL_DOMAIN);
  return { id, email };
}

async function cleanupIdentity(userId: string) {
  const memberships = await dbQuery("membership", "findMany", { where: { userId }, select: { organizationId: true } });
  const organizationIds = (memberships as { organizationId: string }[]).map((m) => m.organizationId);
  await dbQuery("membership", "deleteMany", { where: { userId } });
  if (organizationIds.length > 0) {
    await dbQuery("subscription", "deleteMany", { where: { organizationId: { in: organizationIds } } });
    await dbQuery("customStatusDefinition", "deleteMany", { where: { organizationId: { in: organizationIds } } });
    await dbQuery("organization", "deleteMany", { where: { id: { in: organizationIds } } });
  }
  await dbQuery("user", "deleteMany", { where: { id: userId } });
}

const MOBILE_VIEWPORT = { width: 390, height: 844 };

test.describe("Google staff sign-up completion — desktop", () => {
  test("a new identity with no workspace: fills in a name, submits, and lands on /dashboard with a real new Organization", async ({
    page,
    context,
    baseURL,
  }) => {
    const identity = newIdentity();
    await injectTestSession(context, identity, baseURL!);

    try {
      await page.goto("/signup/complete");

      await expect(page.getByRole("heading", { name: "Name your workspace" })).toBeVisible();
      await expect(page.getByText(identity.email)).toBeVisible();

      const input = page.getByLabel("Workspace name");
      await input.fill("E2E Google Workspace");
      await page.getByRole("button", { name: "Create workspace" }).click();

      await page.waitForURL(/\/dashboard/);

      const memberships = await dbQuery("membership", "findMany", {
        where: { userId: identity.id, role: "OWNER" },
      });
      expect(memberships).toHaveLength(1);

      const organization = await dbQuery("organization", "findUnique", {
        where: { id: (memberships as { organizationId: string }[])[0]!.organizationId },
      });
      expect((organization as { name: string } | null)?.name).toBe("E2E Google Workspace");
    } finally {
      await cleanupIdentity(identity.id);
    }
  });

  test("keyboard-only: Tab reaches the workspace-name field and Enter submits it", async ({ page, context, baseURL }) => {
    const identity = newIdentity();
    await injectTestSession(context, identity, baseURL!);

    try {
      await page.goto("/signup/complete");

      const input = page.getByLabel("Workspace name");
      await expect(input).toBeFocused(); // autoFocus
      await page.keyboard.type("Keyboard Workspace");
      await page.keyboard.press("Enter");

      await page.waitForURL(/\/dashboard/);
    } finally {
      await cleanupIdentity(identity.id);
    }
  });

  test("an identity that already has a workspace is redirected straight to the dashboard, never shown the form again", async ({
    page,
    context,
    baseURL,
  }) => {
    const identity = newIdentity();
    await injectTestSession(context, identity, baseURL!);

    try {
      await page.goto("/signup/complete");
      await page.getByLabel("Workspace name").fill("Already Completed");
      await page.getByRole("button", { name: "Create workspace" }).click();
      await page.waitForURL(/\/dashboard/);

      // Revisiting the completion page afterward (refresh, back button, a
      // second tab) must never show the form again.
      await page.goto("/signup/complete");
      await page.waitForURL(/\/dashboard/);
      await expect(page.getByRole("heading", { name: "Name your workspace" })).not.toBeVisible();
    } finally {
      await cleanupIdentity(identity.id);
    }
  });
});

test.describe("Google staff sign-up completion — mobile", () => {
  test.use({ viewport: MOBILE_VIEWPORT });

  test("the form and its button stay visible and fit the viewport", async ({ page, context, baseURL }) => {
    const identity = newIdentity();
    await injectTestSession(context, identity, baseURL!);

    try {
      await page.goto("/signup/complete");

      const input = page.getByLabel("Workspace name");
      await expect(input).toBeVisible();
      const button = page.getByRole("button", { name: "Create workspace" });
      await expect(button).toBeVisible();

      const box = await button.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x + box!.width).toBeLessThanOrEqual(MOBILE_VIEWPORT.width);
    } finally {
      await cleanupIdentity(identity.id);
    }
  });
});
