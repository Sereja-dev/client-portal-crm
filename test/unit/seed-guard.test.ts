import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertSeedTargetIsAllowed,
  extractSupabaseProjectRefFromApiUrl,
  extractSupabaseProjectRefFromDatabaseUrl,
  SeedTargetNotAllowedError,
} from "../../prisma/seed-guard";

const execFileAsync = promisify(execFile);

// All refs below are synthetic 20-char placeholders — never a real project.
const REF_A = "aaaaaaaaaaaaaaaaaaaa";
const REF_B = "bbbbbbbbbbbbbbbbbbbb";

const apiUrl = (ref: string) => `https://${ref}.supabase.co`;
const directDbUrl = (ref: string) => `postgresql://postgres:pw@db.${ref}.supabase.co:5432/postgres`;
const poolerDbUrl = (ref: string) =>
  `postgresql://postgres.${ref}:pw@aws-0-us-east-1.pooler.supabase.com:6543/postgres`;

describe("extractSupabaseProjectRefFromApiUrl", () => {
  it("extracts the ref from a well-formed hosted API URL", () => {
    expect(extractSupabaseProjectRefFromApiUrl(apiUrl(REF_A))).toBe(REF_A);
  });

  it("is case-insensitive and tolerates a trailing slash", () => {
    expect(extractSupabaseProjectRefFromApiUrl(`https://${REF_A.toUpperCase()}.supabase.co/`)).toBe(
      REF_A,
    );
  });

  it("returns null for anything other than the exact hosted format", () => {
    expect(extractSupabaseProjectRefFromApiUrl(undefined)).toBeNull();
    expect(extractSupabaseProjectRefFromApiUrl("")).toBeNull();
    expect(extractSupabaseProjectRefFromApiUrl("not-a-url")).toBeNull();
    expect(extractSupabaseProjectRefFromApiUrl("https://example.com")).toBeNull();
    expect(extractSupabaseProjectRefFromApiUrl("http://" + REF_A + ".supabase.co")).toBeNull(); // not https
    expect(extractSupabaseProjectRefFromApiUrl(`https://${REF_A}x.supabase.co`)).toBeNull(); // wrong length
    expect(extractSupabaseProjectRefFromApiUrl(`https://sub.${REF_A}.supabase.co`)).toBeNull(); // extra label
  });
});

describe("extractSupabaseProjectRefFromDatabaseUrl", () => {
  it("extracts the ref from a direct connection URL", () => {
    expect(extractSupabaseProjectRefFromDatabaseUrl(directDbUrl(REF_A))).toEqual({
      ref: REF_A,
      kind: "direct",
    });
  });

  it("extracts the ref from a pooler connection URL's username", () => {
    expect(extractSupabaseProjectRefFromDatabaseUrl(poolerDbUrl(REF_A))).toEqual({
      ref: REF_A,
      kind: "pooler",
    });
  });

  it("is case-insensitive on both hostname and username", () => {
    const url = `postgresql://POSTGRES.${REF_A.toUpperCase()}:pw@AWS-0-us-east-1.POOLER.supabase.com:6543/postgres`;
    expect(extractSupabaseProjectRefFromDatabaseUrl(url)).toEqual({ ref: REF_A, kind: "pooler" });
  });

  it("decodes a percent-encoded pooler username correctly", () => {
    // "postgres.<ref>" with the dot percent-encoded — still a valid, unambiguous username.
    const encodedUser = `postgres%2E${REF_A}`;
    const url = `postgresql://${encodedUser}:pw@aws-0-us-east-1.pooler.supabase.com:6543/postgres`;
    expect(extractSupabaseProjectRefFromDatabaseUrl(url)).toEqual({ ref: REF_A, kind: "pooler" });
  });

  it("fails closed on a genuinely local Postgres database rather than guessing", () => {
    expect(
      extractSupabaseProjectRefFromDatabaseUrl("postgresql://postgres:postgres@localhost:5432/mydb"),
    ).toEqual({ ref: null, kind: "unrecognized" });
  });

  it("fails closed on a custom domain or proxy in front of Postgres", () => {
    expect(
      extractSupabaseProjectRefFromDatabaseUrl("postgresql://user:pw@db.mycompany.example.com:5432/app"),
    ).toEqual({ ref: null, kind: "unrecognized" });
  });

  it("fails closed on a pooler hostname whose username isn't the expected postgres.<ref> shape", () => {
    expect(
      extractSupabaseProjectRefFromDatabaseUrl(
        "postgresql://not-postgres-user:pw@aws-0-us-east-1.pooler.supabase.com:6543/postgres",
      ),
    ).toEqual({ ref: null, kind: "unrecognized" });
  });

  it("fails closed on missing, empty, or malformed URLs", () => {
    expect(extractSupabaseProjectRefFromDatabaseUrl(undefined)).toEqual({
      ref: null,
      kind: "unrecognized",
    });
    expect(extractSupabaseProjectRefFromDatabaseUrl("")).toEqual({ ref: null, kind: "unrecognized" });
    expect(extractSupabaseProjectRefFromDatabaseUrl("not-a-url")).toEqual({
      ref: null,
      kind: "unrecognized",
    });
    expect(extractSupabaseProjectRefFromDatabaseUrl("mysql://db.whatever.supabase.co:3306/x")).toEqual({
      ref: null,
      kind: "unrecognized",
    }); // wrong protocol
  });
});

describe("assertSeedTargetIsAllowed", () => {
  it("accepts when the Auth target, a direct database URL, and the allowlist all agree", () => {
    expect(() =>
      assertSeedTargetIsAllowed({
        supabaseApiUrl: apiUrl(REF_A),
        databaseUrl: directDbUrl(REF_A),
        allowedProjectRef: REF_A,
        blockedProjectRefs: undefined,
      }),
    ).not.toThrow();
  });

  it("accepts when the Auth target, a pooler database URL, and the allowlist all agree", () => {
    expect(() =>
      assertSeedTargetIsAllowed({
        supabaseApiUrl: apiUrl(REF_A),
        databaseUrl: poolerDbUrl(REF_A),
        allowedProjectRef: REF_A,
        blockedProjectRefs: undefined,
      }),
    ).not.toThrow();
  });

  it("documents the trust model's real limit: a fully self-consistent target is accepted even though nothing here can know whether it's Production", () => {
    // This is not a bug to fix — it's the boundary of what three agreeing,
    // operator-supplied strings can ever prove from inside this process.
    expect(() =>
      assertSeedTargetIsAllowed({
        supabaseApiUrl: apiUrl(REF_A),
        databaseUrl: directDbUrl(REF_A),
        allowedProjectRef: REF_A,
        blockedProjectRefs: undefined,
      }),
    ).not.toThrow();
  });

  it("NEGATIVE CONTROL: rejects an Auth/database mismatch that the previous guard would have passed", () => {
    const config = {
      supabaseApiUrl: apiUrl(REF_A),
      databaseUrl: directDbUrl(REF_B), // a different project than the Auth URL
      allowedProjectRef: REF_A,
      blockedProjectRefs: undefined,
    };

    // The previous guard checked only this one comparison — and it passes,
    // proving this exact configuration would have gone through unguarded.
    expect(extractSupabaseProjectRefFromApiUrl(config.supabaseApiUrl)).toBe(config.allowedProjectRef);

    // The corrected guard additionally checks the database target and catches it.
    expect(() => assertSeedTargetIsAllowed(config)).toThrow(SeedTargetNotAllowedError);
    expect(() => assertSeedTargetIsAllowed(config)).toThrow(/do not match/);
  });

  it("rejects when the allowlist is missing", () => {
    expect(() =>
      assertSeedTargetIsAllowed({
        supabaseApiUrl: apiUrl(REF_A),
        databaseUrl: directDbUrl(REF_A),
        allowedProjectRef: undefined,
        blockedProjectRefs: undefined,
      }),
    ).toThrow(SeedTargetNotAllowedError);
  });

  it("rejects when the allowlist value doesn't match the agreeing Auth/database target", () => {
    expect(() =>
      assertSeedTargetIsAllowed({
        supabaseApiUrl: apiUrl(REF_A),
        databaseUrl: directDbUrl(REF_A),
        allowedProjectRef: REF_B,
        blockedProjectRefs: undefined,
      }),
    ).toThrow(SeedTargetNotAllowedError);
  });

  it("rejects a local Postgres DATABASE_URL even when the Auth URL and allowlist agree with each other", () => {
    expect(() =>
      assertSeedTargetIsAllowed({
        supabaseApiUrl: apiUrl(REF_A),
        databaseUrl: "postgresql://postgres:postgres@localhost:5432/mydb",
        allowedProjectRef: REF_A,
        blockedProjectRefs: undefined,
      }),
    ).toThrow(SeedTargetNotAllowedError);
  });

  it("rejects an unrecognized Auth URL even when the database and allowlist agree with each other", () => {
    expect(() =>
      assertSeedTargetIsAllowed({
        supabaseApiUrl: "https://my-company-dashboard.example.com",
        databaseUrl: directDbUrl(REF_A),
        allowedProjectRef: REF_A,
        blockedProjectRefs: undefined,
      }),
    ).toThrow(SeedTargetNotAllowedError);
  });

  it("rejects a malformed/whitespace-only allowlist value rather than treating it as unset-but-fine", () => {
    expect(() =>
      assertSeedTargetIsAllowed({
        supabaseApiUrl: apiUrl(REF_A),
        databaseUrl: directDbUrl(REF_A),
        allowedProjectRef: "   ",
        blockedProjectRefs: undefined,
      }),
    ).toThrow(SeedTargetNotAllowedError);
  });

  it("never suggests a value to copy into the allowlist in any error message", () => {
    try {
      assertSeedTargetIsAllowed({
        supabaseApiUrl: apiUrl(REF_A),
        databaseUrl: directDbUrl(REF_A),
        allowedProjectRef: undefined,
        blockedProjectRefs: undefined,
      });
      expect.unreachable("expected assertSeedTargetIsAllowed to throw");
    } catch (error) {
      const message = (error as Error).message;
      expect(message).not.toContain(REF_A);
      expect(message.toLowerCase()).not.toMatch(/set it to/);
    }
  });

  it("blocklist rejects an otherwise fully-agreeing target, independent of the allowlist", () => {
    expect(() =>
      assertSeedTargetIsAllowed({
        supabaseApiUrl: apiUrl(REF_A),
        databaseUrl: directDbUrl(REF_A),
        allowedProjectRef: REF_A,
        blockedProjectRefs: REF_A,
      }),
    ).toThrow(SeedTargetNotAllowedError);
  });

  it("blocklist is checked case-insensitively and among multiple comma-separated entries", () => {
    expect(() =>
      assertSeedTargetIsAllowed({
        supabaseApiUrl: apiUrl(REF_A),
        databaseUrl: directDbUrl(REF_A),
        allowedProjectRef: REF_A,
        blockedProjectRefs: `${REF_B}, ${REF_A.toUpperCase()}`,
      }),
    ).toThrow(SeedTargetNotAllowedError);
  });

  it("an unpopulated blocklist provides no protection on its own — passing it empty behaves identically to omitting it", () => {
    expect(() =>
      assertSeedTargetIsAllowed({
        supabaseApiUrl: apiUrl(REF_A),
        databaseUrl: directDbUrl(REF_A),
        allowedProjectRef: REF_A,
        blockedProjectRefs: "",
      }),
    ).not.toThrow();
  });
});

describe("real seed entry point (prisma/seed.ts) — synthetic values only, no real network target", () => {
  const seedScript = join(__dirname, "../../prisma/seed.ts");

  async function runSeed(env: Record<string, string | undefined>) {
    try {
      const { stdout, stderr } = await execFileAsync(
        "npx",
        ["tsx", seedScript],
        { env: { ...process.env, ...env }, timeout: 15_000 },
      );
      return { stdout, stderr, failed: false };
    } catch (error) {
      const execError = error as { stdout?: string; stderr?: string };
      return { stdout: execError.stdout ?? "", stderr: execError.stderr ?? "", failed: true };
    }
  }

  it("rejects before any network attempt when the allowlist is unset", async () => {
    const result = await runSeed({
      NEXT_PUBLIC_SUPABASE_URL: apiUrl(REF_A),
      DATABASE_URL: directDbUrl(REF_A),
      SUPABASE_SERVICE_ROLE_KEY: "synthetic-not-a-real-key",
      SEED_ALLOWED_SUPABASE_PROJECT_REF: undefined,
    });
    expect(result.failed).toBe(true);
    expect(result.stderr).toContain("SeedTargetNotAllowedError");
    // If this ever contains a network-layer error instead, the guard ran too late or not at all.
    expect(result.stderr).not.toMatch(/ENOTFOUND|ECONNREFUSED|AuthRetryableFetchError|fetch failed/);
  }, 20_000);

  it("rejects before any network attempt when Auth and database targets disagree", async () => {
    const result = await runSeed({
      NEXT_PUBLIC_SUPABASE_URL: apiUrl(REF_A),
      DATABASE_URL: directDbUrl(REF_B),
      SUPABASE_SERVICE_ROLE_KEY: "synthetic-not-a-real-key",
      SEED_ALLOWED_SUPABASE_PROJECT_REF: REF_A,
    });
    expect(result.failed).toBe(true);
    expect(result.stderr).toContain("SeedTargetNotAllowedError");
    expect(result.stderr).not.toMatch(/ENOTFOUND|ECONNREFUSED|AuthRetryableFetchError|fetch failed/);
  }, 20_000);

  it("passes the guard (and only then hits a real network attempt) once every value agrees", async () => {
    const result = await runSeed({
      NEXT_PUBLIC_SUPABASE_URL: apiUrl(REF_A), // not a real Supabase project — fails at the network layer
      DATABASE_URL: directDbUrl(REF_A),
      SUPABASE_SERVICE_ROLE_KEY: "synthetic-not-a-real-key",
      SEED_ALLOWED_SUPABASE_PROJECT_REF: REF_A,
    });
    expect(result.failed).toBe(true);
    expect(result.stderr).not.toContain("SeedTargetNotAllowedError");
    // It got past the guard and attempted a real call, which fails only
    // because REF_A's ".supabase.co" host is synthetic and unreachable.
    expect(result.stderr).toMatch(/ENOTFOUND|AuthRetryableFetchError|fetch failed/);
  }, 20_000);
});
