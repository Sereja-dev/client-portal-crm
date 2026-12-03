import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma/enums";
import { signInWithGoogle } from "@/lib/auth/google-sign-in-action";
import { setMockOAuthSignInConfig, getMockOAuthSignInCalls, resetAuthMock } from "../../support/auth-mock";
import { RedirectSignal, resetNavigationMock } from "../../support/navigation-mock";
import { seedTestData, cleanupTestData, type TestFixtures } from "../../fixtures/seed";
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

function signInForm(extra?: Record<string, string>): FormData {
  const formData = new FormData();
  formData.set("redirectTo", "/dashboard");
  formData.set("from", "login");
  for (const [key, value] of Object.entries(extra ?? {})) {
    formData.set(key, value);
  }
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

describe("signInWithGoogle — explicit invitation context (Invitation Context Preservation correction)", () => {
  let fixtures: TestFixtures;
  const createdInvitationIds: string[] = [];

  beforeAll(async () => {
    fixtures = await seedTestData();
  });

  afterEach(() => {
    setFlag(ORIGINAL_FLAG);
    resetAuthMock();
    resetNavigationMock();
  });

  afterAll(async () => {
    await prisma.invitation.deleteMany({ where: { id: { in: createdInvitationIds } } });
    await cleanupTestData(fixtures);
  });

  it("with a valid, explicit invitation token: carries it through unchanged to the callback URL Supabase is given", async () => {
    setFlag("true");
    const invitation = await prisma.invitation.create({
      data: {
        organizationId: fixtures.orgA.id,
        email: "google-invite-carry-through@test.local",
        role: Role.MEMBER,
        token: randomUUID(),
        status: "PENDING",
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        invitedById: fixtures.owner.id,
      },
    });
    createdInvitationIds.push(invitation.id);
    setMockOAuthSignInConfig({ kind: "success", url: "https://accounts.google.com/o/oauth2/authorize?mock=1" });

    let caught: unknown;
    try {
      await signInWithGoogle(initialState, signInForm({ invitationToken: invitation.token, from: "signup" }));
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(RedirectSignal);

    const calls = getMockOAuthSignInCalls();
    expect(calls).toHaveLength(1);
    const redirectTo = new URL(calls[0]!.redirectTo!);
    expect(redirectTo.pathname).toBe("/auth/callback");
    expect(redirectTo.searchParams.get("invitationToken")).toBe(invitation.token);
  });

  it("with an explicit invitation token that no longer re-validates (expired): returns the same clear error the email/password signup path already returns for this, and never calls signInWithOAuth", async () => {
    setFlag("true");
    const invitation = await prisma.invitation.create({
      data: {
        organizationId: fixtures.orgA.id,
        email: "google-invite-expired@test.local",
        role: Role.MEMBER,
        token: randomUUID(),
        status: "PENDING",
        expiresAt: new Date(Date.now() - 1000), // already expired
        invitedById: fixtures.owner.id,
      },
    });
    createdInvitationIds.push(invitation.id);
    // Deliberately no setMockOAuthSignInConfig() — if signInWithGoogle
    // called supabase.auth.signInWithOAuth() anyway, the mock itself
    // would throw, failing this test loudly: the whole point is that a
    // stale explicit invitation must stop this function before it ever
    // reaches Supabase, never silently fall through to a contextless
    // standalone Google sign-up.
    const result = await signInWithGoogle(initialState, signInForm({ invitationToken: invitation.token, from: "signup" }));

    // Exact same message src/app/(auth)/signup/actions.ts's signup()
    // already returns for this identical situation on the email/password
    // path — not a new message invented for Google.
    expect(result.error).toBe("This invitation is no longer available. Please refresh and try again.");
  });

  it("with a nonexistent invitation token: same clear error, never calls signInWithOAuth", async () => {
    setFlag("true");
    const result = await signInWithGoogle(
      initialState,
      signInForm({ invitationToken: "not-a-real-token", from: "signup" }),
    );
    expect(result.error).toBe("This invitation is no longer available. Please refresh and try again.");
  });

  it("with no invitation token at all: proceeds normally (unaffected — this app has no automatic lookup-by-email anywhere)", async () => {
    setFlag("true");
    setMockOAuthSignInConfig({ kind: "success", url: "https://accounts.google.com/o/oauth2/authorize?mock=1" });

    let caught: unknown;
    try {
      await signInWithGoogle(initialState, signInForm({ from: "signup" }));
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(RedirectSignal);

    const calls = getMockOAuthSignInCalls();
    const redirectTo = new URL(calls[0]!.redirectTo!);
    expect(redirectTo.searchParams.has("invitationToken")).toBe(false);
  });
});
