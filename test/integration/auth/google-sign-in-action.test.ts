import { afterEach, describe, expect, it } from "vitest";
import { signInWithGoogle } from "@/lib/auth/google-sign-in-action";
import { setMockOAuthSignInConfig, resetAuthMock } from "../../support/auth-mock";
import { RedirectSignal, resetNavigationMock } from "../../support/navigation-mock";
import type { AuthActionState } from "@/types";

/**
 * Google Auth Review Correction 2 — signInWithGoogle() itself had NO
 * dedicated test anywhere in this suite before this file: every prior
 * test exercised either /auth/callback (after the provider hop), the
 * completion screen (after a session already exists), or only the
 * button's rendering. This is the first coverage of the initiation
 * action's own behavior, most importantly the newly-added
 * isGoogleAuthEnabled() gate — hiding the button alone never stopped a
 * direct POST to this Server Action from running.
 */

const initialState: AuthActionState = { error: null };

function signInForm(): FormData {
  const formData = new FormData();
  formData.set("redirectTo", "/dashboard");
  formData.set("from", "login");
  return formData;
}

const ORIGINAL_FLAG = process.env.GOOGLE_AUTH_ENABLED;

function setFlag(value: string | undefined): void {
  if (value === undefined) {
    delete process.env.GOOGLE_AUTH_ENABLED;
  } else {
    process.env.GOOGLE_AUTH_ENABLED = value;
  }
}

describe("signInWithGoogle — initiation action", () => {
  afterEach(() => {
    setFlag(ORIGINAL_FLAG);
    resetAuthMock();
    resetNavigationMock();
  });

  it("with the flag off (default/unset): returns a safe error and never calls signInWithOAuth", async () => {
    setFlag(undefined);
    // Deliberately no setMockOAuthSignInConfig() — if signInWithGoogle
    // called supabase.auth.signInWithOAuth() anyway, the mock itself
    // would throw, failing this test loudly.
    const result = await signInWithGoogle(initialState, signInForm());

    expect(result.error).toBe("Google sign-in isn't available right now. Please use email instead.");
  });

  it("with the flag explicitly false-ish (not the exact literal \"true\"): still returns the safe error", async () => {
    setFlag("1");
    const result = await signInWithGoogle(initialState, signInForm());
    expect(result.error).toBe("Google sign-in isn't available right now. Please use email instead.");
  });

  it("with the flag on: proceeds normally and redirects to the URL Supabase returned", async () => {
    setFlag("true");
    setMockOAuthSignInConfig({ kind: "success", url: "https://accounts.google.com/o/oauth2/authorize?mock=1" });

    let caught: unknown;
    try {
      await signInWithGoogle(initialState, signInForm());
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(RedirectSignal);
    expect((caught as RedirectSignal).url).toBe("https://accounts.google.com/o/oauth2/authorize?mock=1");
  });

  it("with the flag on but Supabase itself returning an error: returns a safe, generic message", async () => {
    setFlag("true");
    setMockOAuthSignInConfig({ kind: "error", message: "provider_disabled: Google is not enabled for this project" });

    const result = await signInWithGoogle(initialState, signInForm());

    expect(result.error).toBe("Google sign-in isn't available right now. Please try email instead.");
    expect(result.error).not.toContain("provider_disabled");
  });
});
