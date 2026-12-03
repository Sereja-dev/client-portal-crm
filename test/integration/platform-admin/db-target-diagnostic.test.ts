import { afterEach, describe, expect, it } from "vitest";
import { getDbTargetDiagnosticResult } from "@/lib/platform-admin/db-target-diagnostic";
import { setMockAuthUser, resetAuthMock } from "../../support/auth-mock";

const ORIGINAL_FLAG = process.env.DB_TARGET_DIAGNOSTIC_ENABLED;
const ORIGINAL_ADMIN_EMAILS = process.env.PLATFORM_ADMIN_EMAILS;
const ORIGINAL_DIRECT_URL = process.env.DIRECT_URL;
const ORIGINAL_DATABASE_URL = process.env.DATABASE_URL;
const ORIGINAL_VERCEL_URL = process.env.VERCEL_URL;

function restore(name: string, original: string | undefined) {
  if (original === undefined) delete process.env[name];
  else process.env[name] = original;
}

afterEach(() => {
  resetAuthMock();
  restore("DB_TARGET_DIAGNOSTIC_ENABLED", ORIGINAL_FLAG);
  restore("PLATFORM_ADMIN_EMAILS", ORIGINAL_ADMIN_EMAILS);
  restore("DIRECT_URL", ORIGINAL_DIRECT_URL);
  restore("DATABASE_URL", ORIGINAL_DATABASE_URL);
  restore("VERCEL_URL", ORIGINAL_VERCEL_URL);
});

describe("getDbTargetDiagnosticResult", () => {
  it("fails closed (404) when the feature flag is unset, even for an authenticated admin", async () => {
    delete process.env.DB_TARGET_DIAGNOSTIC_ENABLED;
    process.env.PLATFORM_ADMIN_EMAILS = "owner@example.com";
    setMockAuthUser({ id: "11111111-1111-1111-1111-111111111111", email: "owner@example.com" });

    const result = await getDbTargetDiagnosticResult();
    expect(result).toEqual({ ok: false, status: 404 });
  });

  it("fails closed (404) when the feature flag is set to a near-miss value, not exactly 'true'", async () => {
    process.env.DB_TARGET_DIAGNOSTIC_ENABLED = "True";
    process.env.PLATFORM_ADMIN_EMAILS = "owner@example.com";
    setMockAuthUser({ id: "11111111-1111-1111-1111-111111111111", email: "owner@example.com" });

    const result = await getDbTargetDiagnosticResult();
    expect(result).toEqual({ ok: false, status: 404 });
  });

  it("fails closed (404) when the flag is on but there is no authenticated session", async () => {
    process.env.DB_TARGET_DIAGNOSTIC_ENABLED = "true";
    process.env.PLATFORM_ADMIN_EMAILS = "owner@example.com";
    setMockAuthUser(null);

    const result = await getDbTargetDiagnosticResult();
    expect(result).toEqual({ ok: false, status: 404 });
  });

  it("fails closed (404) when the flag is on but the session is not a platform admin", async () => {
    process.env.DB_TARGET_DIAGNOSTIC_ENABLED = "true";
    process.env.PLATFORM_ADMIN_EMAILS = "owner@example.com";
    setMockAuthUser({ id: "22222222-2222-2222-2222-222222222222", email: "someone-else@example.com" });

    const result = await getDbTargetDiagnosticResult();
    expect(result).toEqual({ ok: false, status: 404 });
  });

  it("returns only the derived, non-secret identifiers for an authenticated platform admin with the flag on, including the deployment's own VERCEL_URL", async () => {
    process.env.DB_TARGET_DIAGNOSTIC_ENABLED = "true";
    process.env.PLATFORM_ADMIN_EMAILS = "owner@example.com";
    process.env.DIRECT_URL = "postgresql://postgres:very-secret-password@db.sentinelfakerefabc123.supabase.co:5432/postgres";
    process.env.DATABASE_URL = "postgresql://postgres.sentinelfakerefabc123:very-secret-password@aws-0-us-east-1.pooler.supabase.com:6543/postgres";
    process.env.VERCEL_URL = "client-portal-crm-abc123xyz.vercel.app";
    setMockAuthUser({ id: "11111111-1111-1111-1111-111111111111", email: "owner@example.com" });

    const result = await getDbTargetDiagnosticResult();
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.data.directUrlConfig).toEqual({ ok: true, ref: "sentinelfakerefabc123", dbName: "postgres", shape: "direct" });
    expect(result.data.databaseUrlConfig).toEqual({ ok: true, ref: "sentinelfakerefabc123", dbName: "postgres", shape: "pooler" });
    expect(result.data.deployment.deploymentUrl).toBe("client-portal-crm-abc123xyz.vercel.app");

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("very-secret-password");
    expect(serialized).not.toContain("pooler.supabase.com");
    expect(serialized).not.toContain("db.sentinelfakerefabc123.supabase.co");
  });

  it("reports deploymentUrl as null, not a crash, when VERCEL_URL is absent (local dev)", async () => {
    process.env.DB_TARGET_DIAGNOSTIC_ENABLED = "true";
    process.env.PLATFORM_ADMIN_EMAILS = "owner@example.com";
    delete process.env.VERCEL_URL;
    setMockAuthUser({ id: "11111111-1111-1111-1111-111111111111", email: "owner@example.com" });

    const result = await getDbTargetDiagnosticResult();
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.data.deployment.deploymentUrl).toBeNull();
  });

  it("reports a parse failure explicitly rather than a false match when DIRECT_URL/DATABASE_URL are missing or malformed", async () => {
    process.env.DB_TARGET_DIAGNOSTIC_ENABLED = "true";
    process.env.PLATFORM_ADMIN_EMAILS = "owner@example.com";
    delete process.env.DIRECT_URL;
    process.env.DATABASE_URL = "not a url";
    setMockAuthUser({ id: "11111111-1111-1111-1111-111111111111", email: "owner@example.com" });

    const result = await getDbTargetDiagnosticResult();
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.data.directUrlConfig).toEqual({ ok: false, error: "not set" });
    expect(result.data.databaseUrlConfig).toEqual({ ok: false, error: "not a valid URL" });
  });
});
