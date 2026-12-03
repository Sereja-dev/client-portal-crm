import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { parseConnectionConfig } from "@/lib/platform-admin/db-target-diagnostic";

describe("parseConnectionConfig", () => {
  it("parses a direct connection, lowercasing the reference", () => {
    const result = parseConnectionConfig("postgresql://postgres:fakepw@db.SentinelFakeRefAbc123.supabase.co:5432/postgres");
    expect(result).toEqual({ ok: true, ref: "sentinelfakerefabc123", dbName: "postgres", shape: "direct" });
  });

  it("parses a pooler connection's <role>.<ref> username", () => {
    const result = parseConnectionConfig("postgresql://postgres.sentinelfakerefabc123:fakepw@aws-0-us-east-1.pooler.supabase.com:6543/postgres");
    expect(result).toEqual({ ok: true, ref: "sentinelfakerefabc123", dbName: "postgres", shape: "pooler" });
  });

  it("refuses when unset", () => {
    expect(parseConnectionConfig(undefined)).toEqual({ ok: false, error: "not set" });
  });

  it("refuses an unparsable string", () => {
    expect(parseConnectionConfig("not a url at all")).toEqual({ ok: false, error: "not a valid URL" });
  });

  it("refuses an unrecognized hostname", () => {
    const result = parseConnectionConfig("postgresql://postgres:fakepw@example.com:5432/postgres");
    expect(result).toEqual({ ok: false, error: "hostname is not a recognized Supabase direct or pooler shape" });
  });

  it("refuses a pooler username that isn't exactly <role>.<ref>", () => {
    const result = parseConnectionConfig("postgresql://postgres:fakepw@aws-0-us-east-1.pooler.supabase.com:6543/postgres");
    expect(result).toEqual({ ok: false, error: "pooler username is not the expected <role>.<ref> shape" });
  });

  it("refuses an empty database path", () => {
    const result = parseConnectionConfig("postgresql://postgres:fakepw@db.sentinelfakerefabc123.supabase.co:5432/");
    expect(result.ok).toBe(false);
  });

  it("refuses a percent-encoded or multi-segment database path", () => {
    expect(parseConnectionConfig("postgresql://postgres:fakepw@db.sentinelfakerefabc123.supabase.co:5432/my%2Fdb").ok).toBe(false);
    expect(parseConnectionConfig("postgresql://postgres:fakepw@db.sentinelfakerefabc123.supabase.co:5432/a/b").ok).toBe(false);
  });

  it("refuses a connection string carrying ANY query parameter, rather than resolving (or ignoring) a possible ?host=/?user= override", () => {
    // Confirmed elsewhere in this engagement (scripts/prisma-production.mjs's
    // own review): pg and the Prisma migration engine can disagree on which
    // host/user a ?host=/?user= override actually resolves to. This parser
    // has the identical ambiguity for ANY query parameter and refuses
    // outright rather than silently reporting a ref based on the authority
    // hostname while an override could point the real driver elsewhere.
    const direct = parseConnectionConfig("postgresql://postgres:fakepw@db.sentinelfakerefabc123.supabase.co:5432/postgres?host=some-other-host");
    expect(direct).toEqual({ ok: false, error: "connection string has query parameters this diagnostic does not resolve" });

    const pooler = parseConnectionConfig("postgresql://postgres.sentinelfakerefabc123:fakepw@aws-0-us-east-1.pooler.supabase.com:6543/postgres?user=someone-else");
    expect(pooler).toEqual({ ok: false, error: "connection string has query parameters this diagnostic does not resolve" });
  });

  it("never includes the password, username, or hostname anywhere in a successful result", () => {
    const result = parseConnectionConfig("postgresql://postgres.sentinelfakerefabc123:very-secret-password@aws-0-us-east-1.pooler.supabase.com:6543/postgres");
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("very-secret-password");
    expect(serialized).not.toContain("pooler.supabase.com");
  });
});
