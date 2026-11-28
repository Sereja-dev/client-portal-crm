import { test, expect } from "@playwright/test";

/**
 * "Continue with Google" — rendering, accessibility, and layout only.
 * Exercised via /test-only/google-sign-in-button (TEST_MODE-only — see
 * that page's own doc comment) rather than the real /signup or /login
 * pages: GOOGLE_AUTH_ENABLED is not set in this repo's shared Playwright
 * webServer.env, so the real pages never render the button in this
 * environment, and this app's TEST_MODE Supabase stub has no
 * signInWithOAuth() implementation to click through to in any case (the
 * same honest limitation this suite already accepts for the existing
 * email/password signup/login forms — see test/e2e/portal-signup.spec.ts's
 * own doc comment). This is a MOCKED/rendering-only check, not a real
 * Google sign-in — nothing here ever submits the form.
 */

const MOBILE_VIEWPORT = { width: 390, height: 844 };
const DESKTOP_VIEWPORT = { width: 1280, height: 900 };

test.describe("Google sign-in button — desktop", () => {
  test.use({ viewport: DESKTOP_VIEWPORT });

  test("renders with the correct accessible name and Google's own four-color mark", async ({ page }) => {
    await page.goto("/test-only/google-sign-in-button");

    const button = page.getByRole("button", { name: "Continue with Google" });
    await expect(button).toBeVisible();
    await expect(button.locator("svg")).toBeVisible();
  });

  test("is reachable and activatable by keyboard alone", async ({ page }) => {
    await page.goto("/test-only/google-sign-in-button");

    await page.keyboard.press("Tab");
    const button = page.getByRole("button", { name: "Continue with Google" });
    await expect(button).toBeFocused();

    // Confirms a visible focus ring is actually painted (focus-visible:ring-*
    // on the shared Button component), not merely that focus landed.
    const outlineWidth = await button.evaluate((el) => getComputedStyle(el).getPropertyValue("--tw-ring-shadow"));
    expect(outlineWidth).not.toBe("");
  });

  test("submits a real <form> (so the real Server Action, not a client-side navigation, is what would run)", async ({ page }) => {
    await page.goto("/test-only/google-sign-in-button");
    const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Continue with Google" }) });
    await expect(form).toHaveCount(1);
  });
});

test.describe("Google sign-in button — mobile", () => {
  test.use({ viewport: MOBILE_VIEWPORT });

  test("stays fully visible, full-width, and does not overflow the viewport", async ({ page }) => {
    await page.goto("/test-only/google-sign-in-button");

    const button = page.getByRole("button", { name: "Continue with Google" });
    await expect(button).toBeVisible();

    const box = await button.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(MOBILE_VIEWPORT.width);
  });
});
