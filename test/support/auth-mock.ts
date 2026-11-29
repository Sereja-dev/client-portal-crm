// Shared mutable state between test/integration/setup-mocks.ts's vi.mock()
// registrations and whatever integration test currently needs to "be"
// a particular authenticated identity. This is the ONLY thing mocked —
// everything downstream (getOrCreateUser, getCurrentMembership,
// getCurrentPortalUser, and every real Server Action built on top of them)
// runs unmocked, against the real Prisma-backed test database. Per the
// user's explicit constraint, Prisma itself is never mocked.

export type MockAuthUser = {
  id: string;
  email: string;
  user_metadata?: Record<string, unknown>;
};

let currentUser: MockAuthUser | null = null;

/** The identity the mocked Supabase client's auth.getUser() resolves to. */
export function setMockAuthUser(user: MockAuthUser | null): void {
  currentUser = user;
}

export function getMockAuthUser(): MockAuthUser | null {
  return currentUser;
}

/** In-memory cookie jar backing the mocked next/headers cookies(). */
const cookieStore = new Map<string, string>();

export function mockCookies() {
  return {
    get(name: string) {
      const value = cookieStore.get(name);
      return value === undefined ? undefined : { name, value };
    },
    set(name: string, value: string) {
      cookieStore.set(name, value);
    },
    delete(name: string) {
      cookieStore.delete(name);
    },
  };
}

export function resetMockCookies(): void {
  cookieStore.clear();
}

// Matches current-user.ts's own ACTIVE_ORG_COOKIE constant exactly. Real
// requests set this via the org switcher; tests must set it explicitly
// before acting as anyone other than an OWNER — resolveActiveOrganizationId
// only auto-resolves an org from a bare identity via an OWNER membership
// (getOrCreateOrganizationId), so an ADMIN/MEMBER fixture user with no
// cookie set would otherwise have a brand-new personal org silently
// auto-provisioned for them instead of resolving to the fixture org.
const ACTIVE_ORG_COOKIE = "active_organization_id";

/**
 * Aqenra Theme Persistence Phase C2. Matches
 * src/lib/theme/types.ts's THEME_COOKIE_NAME exactly — lets an
 * integration test set the "device cookie" a brand-new User/PortalUser
 * row should be seeded from, via getOrCreateUser()/
 * acceptClientInvitationAction's calls to seedThemeModeFromRequestCookie()
 * (src/lib/theme/request-cookie-seed.ts), the same real, unmocked code
 * every real request runs.
 */
const THEME_COOKIE_NAME = "aqenra_theme";

export function setMockThemeCookie(value: string): void {
  cookieStore.set(THEME_COOKIE_NAME, value);
}

export function setMockActiveOrganization(organizationId: string): void {
  cookieStore.set(ACTIVE_ORG_COOKIE, organizationId);
}

/**
 * SaaS Signup Foundation (Stage 6.1): what the mocked Supabase client's
 * auth.signUp() should do next — configured explicitly per test, one-shot
 * (consumed and cleared by consumeMockSignUpConfig()), the same "must be
 * set before use" discipline as setMockAuthUser() already has for
 * getUser(). "session" mirrors a project with email confirmation
 * disabled (this app's own demo/seed accounts) — the caller is
 * immediately authenticated, so it also sets this as the current mock
 * auth user, exactly like the real SSR client persisting a session
 * cookie that a subsequent getUser() call in the same request then
 * reads back. "pending-confirmation" mirrors a project requiring email
 * confirmation — a real auth user id exists but no session yet, so
 * getUser() must NOT resolve to them. "error" mirrors Supabase rejecting
 * the signup outright (e.g. a duplicate email).
 */
export type MockSignUpConfig =
  | { kind: "session"; id?: string }
  | { kind: "pending-confirmation"; id?: string }
  | { kind: "error"; message: string };

let mockSignUpConfig: MockSignUpConfig | null = null;

export function setMockSignUpConfig(config: MockSignUpConfig): void {
  mockSignUpConfig = config;
}

/** Reads and clears the configured response — throws if a test invoked signUp() without configuring one first, rather than silently guessing a default. */
export function consumeMockSignUpConfig(): MockSignUpConfig {
  if (!mockSignUpConfig) {
    throw new Error(
      "setMockSignUpConfig(...) must be called before invoking a Server Action that calls supabase.auth.signUp().",
    );
  }
  const config = mockSignUpConfig;
  mockSignUpConfig = null;
  return config;
}

/**
 * Portal Analytics persistence foundation (docs/analytics-architecture.md
 * §12, Slice 1) — same one-shot, "must be set before use" discipline as
 * MockSignUpConfig, for the one remaining unmocked Supabase Auth method
 * this stage's tests need: signInWithPassword(). "success" mirrors a real
 * credential match — the caller is immediately authenticated, so it also
 * sets this as the current mock auth user, the same "reflects a persisted
 * session a subsequent getUser() call reads back" behavior signUp's own
 * "session" kind already has. "error" mirrors Supabase rejecting the
 * credentials (never distinguishing wrong-password from unknown-email, the
 * same generic behavior the real portalLogin/login actions already rely
 * on Supabase itself to provide).
 */
export type MockSignInConfig =
  | { kind: "success"; user: MockAuthUser }
  | { kind: "error"; message: string };

let mockSignInConfig: MockSignInConfig | null = null;

export function setMockSignInConfig(config: MockSignInConfig): void {
  mockSignInConfig = config;
}

/** Reads and clears the configured response — throws if a test invoked signInWithPassword() without configuring one first, rather than silently guessing a default. */
export function consumeMockSignInConfig(): MockSignInConfig {
  if (!mockSignInConfig) {
    throw new Error(
      "setMockSignInConfig(...) must be called before invoking a Server Action that calls supabase.auth.signInWithPassword().",
    );
  }
  const config = mockSignInConfig;
  mockSignInConfig = null;
  return config;
}

/**
 * Signup-confirmation defect fix (Invited Signup Confirmation Redirect
 * Investigation). src/app/auth/confirm/route.ts's own type=signup branch
 * calls supabase.auth.verifyOtp({type:"signup", token_hash}) — this is
 * the mocked equivalent, one-shot like every sibling config here.
 * "success" mirrors a real, valid token_hash: the caller is immediately
 * authenticated, so it also sets this as the current mock auth user,
 * exactly like signUp's own "session" kind and signInWithPassword's own
 * "success" kind already do. "error" mirrors an invalid/expired/already-
 * used token_hash.
 */
export type MockVerifyOtpConfig =
  | { kind: "success"; user: MockAuthUser }
  | { kind: "error"; message: string };

let mockVerifyOtpConfig: MockVerifyOtpConfig | null = null;

export function setMockVerifyOtpConfig(config: MockVerifyOtpConfig): void {
  mockVerifyOtpConfig = config;
}

/** Reads and clears the configured response — throws if a test invoked verifyOtp() without configuring one first, rather than silently guessing a default. */
export function consumeMockVerifyOtpConfig(): MockVerifyOtpConfig {
  if (!mockVerifyOtpConfig) {
    throw new Error(
      "setMockVerifyOtpConfig(...) must be called before invoking a Route Handler that calls supabase.auth.verifyOtp().",
    );
  }
  const config = mockVerifyOtpConfig;
  mockVerifyOtpConfig = null;
  return config;
}

/**
 * Google OAuth — the mocked equivalent of
 * supabase.auth.exchangeCodeForSession(code), called by
 * src/app/auth/callback/route.ts. "success" mirrors a real, valid
 * authorization code: the caller is immediately authenticated, so it also
 * sets this as the current mock auth user, the same "reflects a persisted
 * session a subsequent getUser()/getOrCreateUser() call in the same
 * request then reads back" behavior every sibling config here already
 * has. "error" mirrors Supabase rejecting the exchange (expired/invalid
 * code, PKCE verifier mismatch, provider error) — the callback route
 * never surfaces this raw message to the user, only a fixed generic one,
 * so tests assert on the route's own redirect behavior, not this string.
 */
export type MockExchangeCodeConfig =
  | { kind: "success"; user: MockAuthUser & { email_confirmed_at?: string | null } }
  | { kind: "error"; message: string };

let mockExchangeCodeConfig: MockExchangeCodeConfig | null = null;

export function setMockExchangeCodeConfig(config: MockExchangeCodeConfig): void {
  mockExchangeCodeConfig = config;
}

/** Reads and clears the configured response — throws if a test invoked exchangeCodeForSession() without configuring one first. */
export function consumeMockExchangeCodeConfig(): MockExchangeCodeConfig {
  if (!mockExchangeCodeConfig) {
    throw new Error(
      "setMockExchangeCodeConfig(...) must be called before invoking a Route Handler that calls supabase.auth.exchangeCodeForSession().",
    );
  }
  const config = mockExchangeCodeConfig;
  mockExchangeCodeConfig = null;
  return config;
}

/**
 * Google OAuth — the mocked equivalent of supabase.auth.signInWithOAuth(),
 * called by src/lib/auth/google-sign-in-action.ts. The real method never
 * makes a network call (it only builds a URL), so "error" here only
 * simulates this app's own code failing to build one, never a Supabase
 * server rejection — see that module's own doc comment.
 */
export type MockOAuthSignInConfig = { kind: "success"; url: string } | { kind: "error"; message: string };

let mockOAuthSignInConfig: MockOAuthSignInConfig | null = null;

export function setMockOAuthSignInConfig(config: MockOAuthSignInConfig): void {
  mockOAuthSignInConfig = config;
}

/** Reads and clears the configured response — throws if a test invoked signInWithOAuth() without configuring one first. */
export function consumeMockOAuthSignInConfig(): MockOAuthSignInConfig {
  if (!mockOAuthSignInConfig) {
    throw new Error(
      "setMockOAuthSignInConfig(...) must be called before invoking a Server Action that calls supabase.auth.signInWithOAuth().",
    );
  }
  const config = mockOAuthSignInConfig;
  mockOAuthSignInConfig = null;
  return config;
}

/**
 * Invitation Context Preservation correction — records the `redirectTo`
 * this app's own signInWithGoogle() actually passed to
 * supabase.auth.signInWithOAuth(), so a test can assert what ended up on
 * the callback URL (e.g. whether `invitationToken` was correctly carried
 * through) instead of only asserting that the call happened at all.
 */
export type MockOAuthSignInCall = { redirectTo?: string };

let mockOAuthSignInCalls: MockOAuthSignInCall[] = [];

export function recordMockOAuthSignInCall(call: MockOAuthSignInCall): void {
  mockOAuthSignInCalls.push(call);
}

export function getMockOAuthSignInCalls(): MockOAuthSignInCall[] {
  return mockOAuthSignInCalls;
}

/**
 * Sign-out scope hardening. Every supabase.auth.signOut() call now passes
 * an explicit scope at some call sites (`local`) and none at others
 * (defaulting to `global`) — this records exactly what each real,
 * unmocked Server Action actually passed, so a test can assert the real
 * argument instead of just asserting "signOut ran" (which "local" and
 * "global" are otherwise indistinguishable behind). One-shot per test via
 * resetAuthMock() clearing the array, same discipline as every other mock
 * config here.
 */
export type MockSignOutCall = { scope?: "global" | "local" | "others" };

let mockSignOutCalls: MockSignOutCall[] = [];

export function recordMockSignOutCall(options?: MockSignOutCall): void {
  mockSignOutCalls.push(options ?? {});
}

export function getMockSignOutCalls(): MockSignOutCall[] {
  return mockSignOutCalls;
}

/** Call in afterEach — clears both the identity and the cookie jar so one test's "logged in as" state never leaks into the next. */
export function resetAuthMock(): void {
  currentUser = null;
  mockSignUpConfig = null;
  mockSignInConfig = null;
  mockVerifyOtpConfig = null;
  mockExchangeCodeConfig = null;
  mockOAuthSignInConfig = null;
  mockOAuthSignInCalls = [];
  mockSignOutCalls = [];
  cookieStore.clear();
}

/** Convenience: "log in as" a fixture user, in the given organization. */
export function actAs(user: MockAuthUser, organizationId: string): void {
  setMockAuthUser(user);
  setMockActiveOrganization(organizationId);
}
