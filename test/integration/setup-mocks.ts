import { randomUUID } from "node:crypto";
import { vi } from "vitest";
import { AuthSessionMissingError, AuthApiError } from "@supabase/supabase-js";
import {
  getMockAuthUser,
  setMockAuthUser,
  consumeMockSignUpConfig,
  consumeMockSignInConfig,
  consumeMockVerifyOtpConfig,
  consumeMockExchangeCodeConfig,
  consumeMockOAuthSignInConfig,
  recordMockOAuthSignInCall,
  mockCookies,
  recordMockSignOutCall,
  consumeMockSignOutFailure,
  consumeMockGetUserFailure,
  type MockSignOutCall,
} from "../support/auth-mock";
import { mockUploadAttachmentObject, mockRemoveAttachmentObject, mockCreateAttachmentSignedUrl } from "../support/storage-mock";
import { mockUploadLogoObject, mockRemoveLogoObject } from "../support/logo-storage-mock";
import { mockRedirect, mockNotFound, mockRevalidatePath } from "../support/navigation-mock";
import { mockSendSlackMessage } from "../support/slack-mock";

// The ONLY things mocked across the whole integration suite — every one
// of them because the REAL implementation needs an actual Next.js request
// context (AsyncLocalStorage) or a live external network call, neither of
// which plain Vitest provides:
//  - next/headers' cookies()
//  - next/navigation's redirect()/notFound()
//  - next/cache's revalidatePath()
//  - @/lib/supabase/server's createClient() (auth.getUser()/signUp() would
//    need a live Supabase Auth network call — stubbed to whatever
//    test/support/auth-mock.ts's setMockAuthUser()/setMockSignUpConfig()
//    currently holds)
//  - @/lib/storage/attachments-storage (imports "server-only", and its
//    real implementation needs a live Supabase Storage bucket)
//  - @/lib/storage/logo-storage (same reasoning, its own dedicated bucket
//    — see logo-mutations.ts's own doc comment for why it's separate)
//  - the "server-only" marker package itself (see every existing unit
//    test's own identical vi.mock — the real package throws unless
//    resolved through Next's own webpack build, which this Vitest
//    integration harness never provides). Invoice System Slice 3,
//    sub-PR 3b's own modules (issue-invoice.ts, storage.ts, logo.ts, and
//    every sub-PR 3a PDF module they import) all carry this marker.
//    Unlike attachments-storage.ts/logo-storage.ts above, storage.ts/
//    logo.ts are NOT module-wide vi.mock()'d — issueInvoice()'s own
//    dependency injection (see its IssueInvoiceDeps type) is what
//    integration tests use instead to control upload/remove/logo-
//    resolution outcomes directly, as plain function arguments, without
//    depending on process.env.TEST_MODE at all (which — deliberately not
//    set anywhere in this integration harness — would otherwise leak
//    into and change the behavior of unrelated TEST_MODE-checking code,
//    e.g. src/lib/billing/provider/provider.ts's own provider-selection
//    branch, found the hard way while building this sub-PR).
// Everything else — getOrCreateUser, getCurrentMembership,
// getCurrentPortalUser, and every real Server Action/query function built
// on them — runs unmodified against the real (test) Postgres via the real
// Prisma client.

vi.mock("server-only", () => ({}));

vi.mock("next/headers", () => ({
  cookies: async () => mockCookies(),
  // Empty headers — getRequestIp() (src/lib/rate-limit/ip.ts) falls back
  // to its own documented "unknown" bucket when neither x-real-ip nor
  // x-forwarded-for is present, exactly like local dev without Vercel.
  headers: async () => new Headers(),
}));

vi.mock("next/navigation", () => ({
  redirect: mockRedirect,
  notFound: mockNotFound,
}));

vi.mock("next/cache", () => ({
  revalidatePath: mockRevalidatePath,
  revalidateTag: mockRevalidatePath,
}));

vi.mock("@/lib/supabase/server", () => ({
  // Stage 6.2.1: the mocked equivalent of the real getVerifiedAuthUser()
  // — not wrapped in React.cache() here (that only actually memoizes
  // inside a real Next.js request-scoped render, which this integration
  // harness deliberately never provides; verified empirically before
  // writing this comment). Reads through to the same mock auth state
  // getUser() below does, so getOrCreateUser() and any direct caller
  // continue to see identical, consistent behavior in tests.
  getVerifiedAuthUser: async () => {
    const user = getMockAuthUser();
    return user ? { ...user, user_metadata: user.user_metadata ?? {} } : null;
  },
  createClient: async () => ({
    auth: {
      async getUser() {
        // Sign-out-reliability correction, follow-up — see
        // setMockGetUserFailure()'s own doc comment: this is the
        // real response SHAPE (`{ data: { user: null }, error }`),
        // using the real AuthSessionMissingError/AuthApiError classes,
        // not a hand-rolled stand-in.
        const failure = consumeMockGetUserFailure();
        if (failure?.mode === "session_missing") {
          return { data: { user: null }, error: new AuthSessionMissingError() };
        }
        if (failure?.mode === "other_error") {
          return {
            data: { user: null },
            error: new AuthApiError("simulated transient auth error, no real Supabase call involved", 500, "unknown"),
          };
        }
        const user = getMockAuthUser();
        return {
          data: { user: user ? { ...user, user_metadata: user.user_metadata ?? {} } : null },
          error: null,
        };
      },
      // Correction (Portal Analytics persistence foundation, verification
      // gap): a real Supabase signOut() clears the session — leaving the
      // mock auth identity set after this call would make a test's own
      // "session signed out" claim untrue, and would leave the mock
      // authenticated as this identity for whatever the same test does
      // next. signInWithPassword()'s own setMockAuthUser(config.user) call
      // is exactly the state this must now undo.
      async signOut(options?: MockSignOutCall) {
        // Sign-out scope hardening — records the exact scope argument
        // (or its absence, i.e. the library's own default) so a test can
        // assert on it directly; see recordMockSignOutCall()'s own doc
        // comment.
        recordMockSignOutCall(options);
        // Sign-out-reliability correction — see
        // setMockSignOutFailure()'s own doc comment for the two distinct
        // failure shapes this simulates and why "resolve_error_no_clear"
        // deliberately does NOT clear the mock identity.
        const failure = consumeMockSignOutFailure();
        if (failure?.mode === "throw") {
          throw new Error("simulated signOut failure, no real Supabase call involved");
        }
        if (failure?.mode === "resolve_error_no_clear") {
          return { error: { message: "simulated signOut failure, no real Supabase call involved" } };
        }
        setMockAuthUser(null);
        return { error: null };
      },
      // Portal Analytics persistence foundation (docs/analytics-architecture.md
      // §12, Slice 1) — see setMockSignInConfig()'s own doc comment for
      // what each configured "kind" simulates. The only Supabase Auth
      // method this suite previously left entirely unmocked; extending it
      // here (rather than extracting portalLogin's own logic into a
      // separately-tested function) lets tests call the real, unmodified
      // portalLogin Server Action directly.
      async signInWithPassword() {
        const config = consumeMockSignInConfig();
        if (config.kind === "error") {
          return { data: { user: null, session: null }, error: { message: config.message } };
        }
        // Mirrors the real SSR client persisting a session cookie that a
        // subsequent getUser() call in the same request then reads back.
        setMockAuthUser(config.user);
        return {
          data: { user: config.user, session: { access_token: "mock-session-token" } },
          error: null,
        };
      },
      // Sale-Ready Phase B, PR1 (Password Recovery) — resetPasswordCore's
      // own generic call; TEST_MODE has no real password to check either
      // (see src/lib/supabase/server.ts's own updateUser stub), so this
      // just reports success unconditionally.
      async updateUser() {
        return { data: { user: null }, error: null };
      },
      // SaaS Signup Foundation (Stage 6.1) — see setMockSignUpConfig()'s
      // own doc comment for what each configured "kind" simulates. Still
      // used by src/app/portal/signup/actions.ts's own direct signUp()
      // call — the signup-confirmation defect fix moved staff signup
      // (src/app/(auth)/signup/actions.ts) off this call entirely (see
      // its own generateToken()/verifyOtp() dependencies below), but this
      // mock stays exactly as-is for the portal flow that still uses it.
      async signUp({ email, options }: { email: string; password: string; options?: { data?: Record<string, unknown> } }) {
        const config = consumeMockSignUpConfig();
        if (config.kind === "error") {
          return { data: { user: null, session: null }, error: { message: config.message } };
        }
        const user = { id: config.id ?? randomUUID(), email, user_metadata: options?.data ?? {} };
        if (config.kind === "session") {
          // Mirrors the real SSR client persisting a session cookie that a
          // subsequent getUser() call in the same request then reads back.
          setMockAuthUser(user);
          return { data: { user, session: { access_token: "mock-session-token" } }, error: null };
        }
        return { data: { user, session: null }, error: null };
      },
      // Signup-confirmation defect fix (Invited Signup Confirmation
      // Redirect Investigation) — see setMockVerifyOtpConfig()'s own doc
      // comment for what each configured "kind" simulates. Used by both
      // src/app/(auth)/signup/actions.ts's own immediate-session branch
      // and src/app/auth/confirm/route.ts's type=signup branch.
      async verifyOtp() {
        const config = consumeMockVerifyOtpConfig();
        if (config.kind === "error") {
          return { data: { user: null, session: null }, error: { message: config.message } };
        }
        // Mirrors the real SSR client persisting a session cookie that a
        // subsequent getUser()/getOrCreateUser() call in the same request
        // then reads back.
        setMockAuthUser(config.user);
        return {
          data: { user: config.user, session: { access_token: "mock-session-token" } },
          error: null,
        };
      },
      // Google OAuth — see setMockExchangeCodeConfig()'s own doc comment
      // for what each configured "kind" simulates. Used by
      // src/app/auth/callback/route.ts.
      async exchangeCodeForSession() {
        const config = consumeMockExchangeCodeConfig();
        if (config.kind === "error") {
          return { data: { user: null, session: null }, error: { message: config.message } };
        }
        const user = { ...config.user, user_metadata: config.user.user_metadata ?? {} };
        // Mirrors the real SSR client persisting a session cookie that a
        // subsequent getUser()/getOrCreateUser() call in the same request
        // then reads back.
        setMockAuthUser(user);
        return {
          data: { user, session: { access_token: "mock-session-token" } },
          error: null,
        };
      },
      // Google OAuth — see setMockOAuthSignInConfig()'s own doc comment.
      // Used by src/lib/auth/google-sign-in-action.ts.
      async signInWithOAuth(params: { options?: { redirectTo?: string } }) {
        recordMockOAuthSignInCall({ redirectTo: params?.options?.redirectTo });
        const config = consumeMockOAuthSignInConfig();
        if (config.kind === "error") {
          return { data: { provider: "google", url: null }, error: { message: config.message } };
        }
        return { data: { provider: "google", url: config.url }, error: null };
      },
    },
  }),
}));

vi.mock("@/lib/storage/attachments-storage", () => ({
  uploadAttachmentObject: mockUploadAttachmentObject,
  removeAttachmentObject: mockRemoveAttachmentObject,
  createAttachmentSignedUrl: mockCreateAttachmentSignedUrl,
}));

vi.mock("@/lib/storage/logo-storage", () => ({
  uploadLogoObject: mockUploadLogoObject,
  removeLogoObject: mockRemoveLogoObject,
}));

// Integrations V1 (Slack Incoming Webhook only) — same "needs a live
// external network call" reasoning as attachments-storage/logo-storage
// above. See test/support/slack-mock.ts's own doc comment.
vi.mock("@/lib/integrations/slack-client", () => ({
  sendSlackMessage: mockSendSlackMessage,
}));

// The rate limiter's store is a real module-level singleton Map (see
// src/lib/rate-limit/store.ts) — it would otherwise persist across every
// integration test file in this one process, and a concurrency test
// firing many accept-invite calls at once (test/integration/invitations/
// concurrent-accept.test.ts) would trip the real 20/hour limit as an
// unrelated side effect. Rate-limiting's own logic (allow/block/isolation/
// sweep) is already exhaustively unit-tested in Stage 3 — Stage 4 only
// needs every limit-guarded action to keep working when never limited.
vi.mock("@/lib/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rate-limit")>();
  return { ...actual, checkRateLimit: () => ({ limited: false }) };
});
