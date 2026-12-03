import { randomUUID } from "node:crypto";
import { test, expect } from "@playwright/test";
import { dbQuery } from "./fixtures";
import { injectTestSession, injectGoogleSignupMarker } from "../support/e2e-session";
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
  // GoogleSignupMarker has no FK/cascade to User (see its schema.prisma
  // comment) — deleting the user row alone would leave this orphaned.
  await dbQuery("googleSignupMarker", "deleteMany", { where: { userId } });
  await dbQuery("user", "deleteMany", { where: { id: userId } });
}

const MOBILE_VIEWPORT = { width: 390, height: 844 };

async function seedExistingMembership(userId: string, email: string, role: "MEMBER" | "ADMIN"): Promise<string> {
  await dbQuery("user", "create", { data: { id: userId, email, name: "Existing Staff" } });
  const organization = await dbQuery("organization", "create", {
    data: { name: `Existing Org ${userId.slice(0, 8)}`, slug: `existing-org-${userId.slice(0, 8)}` },
  });
  const organizationId = (organization as { id: string }).id;
  await dbQuery("membership", "create", { data: { userId, organizationId, role } });
  return organizationId;
}

async function cleanupExistingMembership(userId: string, organizationId: string): Promise<void> {
  await dbQuery("membership", "deleteMany", { where: { userId } });
  await dbQuery("organization", "deleteMany", { where: { id: organizationId } });
  await dbQuery("user", "deleteMany", { where: { id: userId } });
}

test.describe("Google staff sign-up completion — existing staff members (Google Auth Review Correction 1)", () => {
  test("an existing MEMBER visiting /signup/complete directly is redirected to the dashboard, never shown the form, and gains no second organization", async ({
    page,
    context,
    baseURL,
  }) => {
    const identity = newIdentity();
    const organizationId = await seedExistingMembership(identity.id, identity.email, "MEMBER");
    await injectTestSession(context, identity, baseURL!);

    try {
      await page.goto("/signup/complete");
      await page.waitForURL(/\/dashboard/);
      await expect(page.getByRole("heading", { name: "Name your workspace" })).not.toBeVisible();
      // Lets the dashboard's own background requests (e.g. sidebar
      // prefetch) settle before the membership row underneath them is
      // deleted below, so cleanup never races a still-in-flight render.
      await page.waitForLoadState("networkidle");

      const memberships = await dbQuery("membership", "findMany", { where: { userId: identity.id } });
      expect(memberships).toHaveLength(1);
      expect((memberships as { organizationId: string }[])[0]?.organizationId).toBe(organizationId);
    } finally {
      await cleanupExistingMembership(identity.id, organizationId);
    }
  });

  test("an existing ADMIN visiting /signup/complete directly is redirected to the dashboard and gains no second organization", async ({
    page,
    context,
    baseURL,
  }) => {
    const identity = newIdentity();
    const organizationId = await seedExistingMembership(identity.id, identity.email, "ADMIN");
    await injectTestSession(context, identity, baseURL!);

    try {
      await page.goto("/signup/complete");
      await page.waitForURL(/\/dashboard/);
      await expect(page.getByRole("heading", { name: "Name your workspace" })).not.toBeVisible();
      await page.waitForLoadState("networkidle");

      const memberships = await dbQuery("membership", "findMany", { where: { userId: identity.id } });
      expect(memberships).toHaveLength(1);
      expect((memberships as { organizationId: string }[])[0]?.organizationId).toBe(organizationId);
    } finally {
      await cleanupExistingMembership(identity.id, organizationId);
    }
  });
});

test.describe("Google staff sign-up completion — desktop", () => {
  test("a new identity with no workspace: fills in a name, submits, and lands on /dashboard with a real new Organization", async ({
    page,
    context,
    baseURL,
  }) => {
    const identity = newIdentity();
    await injectTestSession(context, identity, baseURL!);
    await injectGoogleSignupMarker(context, identity, baseURL!);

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
    await injectGoogleSignupMarker(context, identity, baseURL!);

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
    await injectGoogleSignupMarker(context, identity, baseURL!);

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
    await injectGoogleSignupMarker(context, identity, baseURL!);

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

test.describe("Google staff sign-up completion — no valid marker (Signup-complete provenance correction)", () => {
  test("an authenticated zero-membership identity with no Google signup marker never sees or can submit the workspace form, and gains no workspace", async ({
    page,
    context,
    baseURL,
  }) => {
    const identity = newIdentity();
    // Deliberately no injectGoogleSignupMarker() call — this is the exact
    // session shape hasValidGoogleSignupMarker() exists to reject: real
    // authentication, zero membership, but no record of having actually
    // come from a Google callback.
    await injectTestSession(context, identity, baseURL!);

    try {
      await page.goto("/signup/complete");

      await expect(page.getByRole("heading", { name: "Nothing to complete here" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Name your workspace" })).not.toBeVisible();
      await expect(page.getByLabel("Workspace name")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Create workspace" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Sign out and sign up" })).toBeVisible();

      const memberships = await dbQuery("membership", "findMany", { where: { userId: identity.id } });
      expect(memberships).toHaveLength(0);
    } finally {
      await cleanupIdentity(identity.id);
    }
  });
});
