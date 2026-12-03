import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

describe("isGoogleAuthEnabled", () => {
  const ORIGINAL = process.env.GOOGLE_AUTH_ENABLED;

  afterEach(() => {
    if (ORIGINAL === undefined) {
      delete process.env.GOOGLE_AUTH_ENABLED;
    } else {
      process.env.GOOGLE_AUTH_ENABLED = ORIGINAL;
    }
    vi.resetModules();
  });

  async function load() {
    const mod = await import("@/lib/auth/google-auth-enabled");
    return mod.isGoogleAuthEnabled;
  }

  it("is false when unset", async () => {
    delete process.env.GOOGLE_AUTH_ENABLED;
    vi.resetModules();
    const isGoogleAuthEnabled = await load();
    expect(isGoogleAuthEnabled()).toBe(false);
  });

  it("is false for anything other than the exact literal string \"true\"", async () => {
    for (const value of ["1", "TRUE", "True", "yes", "enabled", " true", "true "]) {
      process.env.GOOGLE_AUTH_ENABLED = value;
      vi.resetModules();
      const isGoogleAuthEnabled = await load();
      expect(isGoogleAuthEnabled(), `value: ${JSON.stringify(value)}`).toBe(false);
    }
  });

  it("is true only for the exact literal string \"true\"", async () => {
    process.env.GOOGLE_AUTH_ENABLED = "true";
    vi.resetModules();
    const isGoogleAuthEnabled = await load();
    expect(isGoogleAuthEnabled()).toBe(true);
  });
});
