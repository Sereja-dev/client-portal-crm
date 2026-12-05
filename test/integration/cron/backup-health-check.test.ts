import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SendEmailFn } from "@/lib/email/resend-client";

// Same reasoning as test/integration/cron/routes.test.ts and
// test/unit/cron-auth.test.ts — src/lib/cron/auth.ts imports the real
// "server-only" marker package, which throws outside Next's own
// "react-server" resolve condition.
vi.mock("server-only", () => ({}));

// This file's own scoped override — not the shared routes.test.ts file,
// so this route's need to control sendEmailViaResend's return value
// per test never risks interfering with that file's own TEST_MODE-based
// expectations for the other cron routes.
const sendEmailViaResend = vi.hoisted(() => vi.fn<SendEmailFn>(async () => ({ ok: true as const })));
vi.mock("@/lib/email/resend-client", async () => {
  const actual = await vi.importActual<typeof import("@/lib/email/resend-client")>("@/lib/email/resend-client");
  return { ...actual, sendEmailViaResend };
});

const { GET } = await import("@/app/api/cron/backup-health-check/route");

const ORIGINAL_CRON_SECRET = process.env.CRON_SECRET;
const ORIGINAL_TOKEN = process.env.BACKUP_REPO_READONLY_TOKEN;
const ORIGINAL_FROM_EMAIL = process.env.INVITATION_FROM_EMAIL;
const ORIGINAL_ADMIN_EMAILS = process.env.PLATFORM_ADMIN_EMAILS;

const TEST_CRON_SECRET = "integration-test-cron-secret";

function cronRequest(headers: Record<string, string> = {}): Request {
  return new Request("http://localhost/api/cron/backup-health-check", { headers: new Headers(headers) });
}

function restoreEnv() {
  if (ORIGINAL_CRON_SECRET === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = ORIGINAL_CRON_SECRET;
  if (ORIGINAL_TOKEN === undefined) delete process.env.BACKUP_REPO_READONLY_TOKEN;
  else process.env.BACKUP_REPO_READONLY_TOKEN = ORIGINAL_TOKEN;
  if (ORIGINAL_FROM_EMAIL === undefined) delete process.env.INVITATION_FROM_EMAIL;
  else process.env.INVITATION_FROM_EMAIL = ORIGINAL_FROM_EMAIL;
  if (ORIGINAL_ADMIN_EMAILS === undefined) delete process.env.PLATFORM_ADMIN_EMAILS;
  else process.env.PLATFORM_ADMIN_EMAILS = ORIGINAL_ADMIN_EMAILS;
}

function mockFetchResponse(status: number, jsonImpl: () => Promise<unknown>) {
  return vi.fn(async () => ({ ok: status >= 200 && status < 300, status, json: jsonImpl }) as unknown as Response);
}

describe("backup-health-check — authorization (real requireCronAuth, real Route Handler)", () => {
  beforeEach(() => {
    process.env.CRON_SECRET = TEST_CRON_SECRET;
  });
  afterEach(() => {
    restoreEnv();
    vi.unstubAllGlobals();
    sendEmailViaResend.mockClear();
  });

  it("rejects a request with no Authorization header (401)", async () => {
    const response = await GET(cronRequest());
    expect(response.status).toBe(401);
  });

  it("rejects the wrong secret (401)", async () => {
    const response = await GET(cronRequest({ authorization: "Bearer wrong-secret" }));
    expect(response.status).toBe(401);
  });

  it("with CRON_SECRET unset (simulating a misconfigured deployment), rejects even a plausible-looking bearer value", async () => {
    delete process.env.CRON_SECRET;
    const response = await GET(cronRequest({ authorization: "Bearer anything" }));
    expect(response.status).toBe(401);
  });

  it("never reads a session cookie as a substitute for the bearer secret", async () => {
    const response = await GET(cronRequest({ cookie: "some-session-cookie=anything" }));
    expect(response.status).toBe(401);
  });

  it("the correct bearer secret alone is not enough to reach the GitHub API or send any email when required config is missing — this route is safe to call right now, before BACKUP_REPO_READONLY_TOKEN exists", async () => {
    delete process.env.BACKUP_REPO_READONLY_TOKEN;
    delete process.env.INVITATION_FROM_EMAIL;
    delete process.env.PLATFORM_ADMIN_EMAILS;
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const response = await GET(cronRequest({ authorization: `Bearer ${TEST_CRON_SECRET}` }));

    expect(response.status).toBe(500);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(sendEmailViaResend).not.toHaveBeenCalled();
  });
});

describe("backup-health-check — staleness logic (fetch and sendEmailViaResend mocked, auth always valid)", () => {
  beforeEach(() => {
    process.env.CRON_SECRET = TEST_CRON_SECRET;
    process.env.BACKUP_REPO_READONLY_TOKEN = "test-readonly-token";
    process.env.INVITATION_FROM_EMAIL = "noreply@example.com";
    process.env.PLATFORM_ADMIN_EMAILS = "admin@example.com, second-admin@example.com";
  });
  afterEach(() => {
    restoreEnv();
    vi.unstubAllGlobals();
    sendEmailViaResend.mockClear();
  });

  it("a fresh commit (within the staleness threshold) reports ok and never sends an email", async () => {
    const recentDate = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(); // 2 hours ago
    vi.stubGlobal(
      "fetch",
      mockFetchResponse(200, async () => [{ commit: { committer: { date: recentDate } } }]),
    );

    const response = await GET(cronRequest({ authorization: `Bearer ${TEST_CRON_SECRET}` }));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.status).toBe("ok");
    expect(sendEmailViaResend).not.toHaveBeenCalled();
  });

  it("a stale commit (older than the threshold) reports stale and emails every configured admin address", async () => {
    const staleDate = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString(); // 40 days ago — older than the 30-day threshold
    vi.stubGlobal(
      "fetch",
      mockFetchResponse(200, async () => [{ commit: { committer: { date: staleDate } } }]),
    );

    const response = await GET(cronRequest({ authorization: `Bearer ${TEST_CRON_SECRET}` }));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.status).toBe("stale");
    expect(sendEmailViaResend).toHaveBeenCalledTimes(2);
    const recipients = sendEmailViaResend.mock.calls.map((call) => call[0].to);
    expect(recipients.sort()).toEqual(["admin@example.com", "second-admin@example.com"]);
  });

  it("a GitHub API failure is treated as needing an alert, not as a quiet pass", async () => {
    vi.stubGlobal("fetch", mockFetchResponse(500, async () => ({})));

    const response = await GET(cronRequest({ authorization: `Bearer ${TEST_CRON_SECRET}` }));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.status).toBe("check_failed");
    expect(sendEmailViaResend).toHaveBeenCalled();
  });

  it("this route's own source calls requireCronAuth before checkRateLimit, same ordering convention as every other cron route", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync("src/app/api/cron/backup-health-check/route.ts", "utf8");
    const authIndex = source.indexOf("requireCronAuth(");
    const rateLimitIndex = source.indexOf("checkRateLimit(");
    expect(authIndex).toBeGreaterThan(-1);
    expect(rateLimitIndex).toBeGreaterThan(-1);
    expect(authIndex).toBeLessThan(rateLimitIndex);
  });
});
