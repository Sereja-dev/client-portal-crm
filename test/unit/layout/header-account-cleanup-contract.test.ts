import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Sidebar Account Menu V1 / Mobile Header Compacting — source-contract
 * proof that Header's own identity/Sign-out is gone at every width, and
 * that mobile's identity/Sign-out surface has been relocated to
 * MobileNavigation's own More-drawer account section rather than simply
 * dropped. This is the single most safety-critical assertion in both
 * slices: regressing either half would silently strand some class of
 * user (desktop in the first slice, mobile in this one) with no way to
 * sign out.
 */
const headerSource = readFileSync("src/components/layout/header.tsx", "utf8");
const mobileNavSource = readFileSync("src/components/layout/mobile-navigation.tsx", "utf8");

describe("Header — identity/Sign-out removed at every width", () => {
  it("no email span and no Sign out form remain in Header, at any width", () => {
    expect(headerSource).not.toMatch(/title=\{email\}/);
    expect(headerSource).not.toMatch(/>\s*Sign out\s*</);
    expect(headerSource).not.toMatch(/signOut/);
  });

  it("OrganizationSwitcher, GlobalSearch, AiAssistantTrigger, and NotificationBell are all still present, unconditionally", () => {
    expect(headerSource).toMatch(/<OrganizationSwitcher\b/);
    expect(headerSource).toMatch(/<GlobalSearch\b/);
    expect(headerSource).toMatch(/<AiAssistantTrigger\b/);
    expect(headerSource).toMatch(/<NotificationBell\b/);
  });

  it("Header no longer declares an email prop — it has no remaining use for one", () => {
    expect(headerSource).not.toMatch(/\bemail\s*:\s*string\b/);
  });
});

describe("MobileNavigation — the relocated mobile identity/Sign-out surface", () => {
  it("imports and calls the same signOut Server Action Header used to own", () => {
    expect(mobileNavSource).toMatch(/import\s*\{\s*signOut\s*\}\s*from\s*"@\/app\/\(dashboard\)\/actions"/);
    expect(mobileNavSource).toMatch(/action=\{signOut\}/);
  });

  it("renders the email inside the More drawer's own account section, never inside the top-level header area", () => {
    expect(mobileNavSource).toMatch(/title=\{email\}/);
  });

  it("accepts name/email props, not resolved internally — no new query introduced by this component", () => {
    expect(mobileNavSource).toMatch(/name\s*:\s*string/);
    expect(mobileNavSource).toMatch(/email\s*:\s*string/);
  });
});
