import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertSeedTargetIsAllowed,
  classifyDatabaseUrl,
  classifySupabaseApiUrl,
  SeedTargetNotAllowedError,
} from "../../prisma/seed-guard";

const execFileAsync = promisify(execFile);

// All refs below are synthetic 20-char placeholders — never a real project.
const REF_A = "aaaaaaaaaaaaaaaaaaaa";
const REF_B = "bbbbbbbbbbbbbbbbbbbb";

const hostedApiUrl = (ref: string) => `https://${ref}.supabase.co`;
const hostedDirectDbUrl = (ref: string) => `postgresql://postgres:pw@db.${ref}.supabase.co:5432/postgres`;
const hostedPoolerDbUrl = (ref: string) =>
  `postgresql://postgres.${ref}:pw@aws-0-us-east-1.pooler.supabase.com:6543/postgres`;

const LOCAL_API_URL = "http://127.0.0.1:54321";
const LOCAL_DB_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

describe("classifySupabaseApiUrl", () => {
  it("classifies the Supabase CLI's local loopback URL as local", () => {
    expect(classifySupabaseApiUrl(LOCAL_API_URL)).toEqual({ kind: "local" });
    expect(classifySupabaseApiUrl("http://localhost:54321")).toEqual({ kind: "local" });
  });

  it("classifies a well-formed hosted API URL with its ref", () => {
    expect(classifySupabaseApiUrl(hostedApiUrl(REF_A))).toEqual({ kind: "hosted", ref: REF_A });
  });

  it("is case-insensitive and tolerates a trailing slash for hosted URLs", () => {
    expect(classifySupabaseApiUrl(`https://${REF_A.toUpperCase()}.supabase.co/`)).toEqual({
      kind: "hosted",
      ref: REF_A,
    });
  });

  it("does not treat a private-network (LAN) address as local", () => {
    expect(classifySupabaseApiUrl("http://192.168.1.50:54321")).toEqual({ kind: "unrecognized" });
    expect(classifySupabaseApiUrl("http://10.0.0.5:54321")).toEqual({ kind: "unrecognized" });
  });

  it("returns unrecognized for anything else", () => {
    expect(classifySupabaseApiUrl(undefined)).toEqual({ kind: "unrecognized" });
    expect(classifySupabaseApiUrl("")).toEqual({ kind: "unrecognized" });
    expect(classifySupabaseApiUrl("not-a-url")).toEqual({ kind: "unrecognized" });
    expect(classifySupabaseApiUrl("https://example.com")).toEqual({ kind: "unrecognized" });
    expect(classifySupabaseApiUrl(`http://${REF_A}.supabase.co`)).toEqual({ kind: "unrecognized" }); // hosted must be https
    expect(classifySupabaseApiUrl(`https://${REF_A}x.supabase.co`)).toEqual({ kind: "unrecognized" }); // wrong length
  });
});

describe("classifyDatabaseUrl", () => {
  it("classifies the Supabase CLI's local loopback database as local", () => {
    expect(classifyDatabaseUrl(LOCAL_DB_URL)).toEqual({ kind: "local" });
    expect(classifyDatabaseUrl("postgresql://postgres:postgres@localhost:54322/postgres")).toEqual({
      kind: "local",
    });
  });

  it("classifies a direct hosted connection URL with its ref", () => {
    expect(classifyDatabaseUrl(hostedDirectDbUrl(REF_A))).toEqual({
      kind: "hosted",
      ref: REF_A,
      connectionKind: "direct",
    });
  });

  it("classifies a pooler hosted connection URL via its username", () => {
    expect(classifyDatabaseUrl(hostedPoolerDbUrl(REF_A))).toEqual({
      kind: "hosted",
      ref: REF_A,
      connectionKind: "pooler",
    });
  });

  it("is case-insensitive on both hostname and username", () => {
    const url = `postgresql://POSTGRES.${REF_A.toUpperCase()}:pw@AWS-0-us-east-1.POOLER.supabase.com:6543/postgres`;
    expect(classifyDatabaseUrl(url)).toEqual({ kind: "hosted", ref: REF_A, connectionKind: "pooler" });
  });

  it("decodes a percent-encoded pooler username correctly", () => {
    const encodedUser = `postgres%2E${REF_A}`; // the dot, percent-encoded
    const url = `postgresql://${encodedUser}:pw@aws-0-us-east-1.pooler.supabase.com:6543/postgres`;
    expect(classifyDatabaseUrl(url)).toEqual({ kind: "hosted", ref: REF_A, connectionKind: "pooler" });
  });

  it("does not treat a private-network (LAN) Postgres host as local", () => {
    expect(classifyDatabaseUrl("postgresql://postgres:pw@192.168.1.50:5432/db")).toEqual({
      kind: "unrecognized",
    });
  });

  it("fails closed on a custom domain or proxy in front of Postgres", () => {
    expect(
      classifyDatabaseUrl("postgresql://user:pw@db.mycompany.example.com:5432/app"),
    ).toEqual({ kind: "unrecognized" });
  });

  it("fails closed on a pooler hostname whose username isn't the expected postgres.<ref> shape", () => {
    expect(
      classifyDatabaseUrl(
        "postgresql://not-postgres-user:pw@aws-0-us-east-1.pooler.supabase.com:6543/postgres",
      ),
    ).toEqual({ kind: "unrecognized" });
  });

  it("fails closed on missing, empty, malformed, or wrong-protocol URLs", () => {
    expect(classifyDatabaseUrl(undefined)).toEqual({ kind: "unrecognized" });
    expect(classifyDatabaseUrl("")).toEqual({ kind: "unrecognized" });
    expect(classifyDatabaseUrl("not-a-url")).toEqual({ kind: "unrecognized" });
    expect(classifyDatabaseUrl("mysql://db.whatever.supabase.co:3306/x")).toEqual({
      kind: "unrecognized",
    });
  });
});

describe("assertSeedTargetIsAllowed", () => {
  describe("the local path", () => {
    it("accepts a fully local target unconditionally — no ref, allowlist, or remote flag needed", () => {
      expect(() =>
        assertSeedTargetIsAllowed({
          supabaseApiUrl: LOCAL_API_URL,
          databaseUrl: LOCAL_DB_URL,
          allowedProjectRef: undefined,
          allowRemoteTarget: undefined,
          blockedProjectRefs: undefined,
        }),
      ).not.toThrow();
    });

    it("rejects a local database paired with a remote Auth/Storage target", () => {
      expect(() =>
        assertSeedTargetIsAllowed({
          supabaseApiUrl: hostedApiUrl(REF_A),
          databaseUrl: LOCAL_DB_URL,
          allowedProjectRef: REF_A,
          allowRemoteTarget: "true",
          blockedProjectRefs: undefined,
        }),
      ).toThrow(SeedTargetNotAllowedError);
    });

    it("rejects a local Auth/Storage target paired with a remote database (the reverse mix)", () => {
      expect(() =>
        assertSeedTargetIsAllowed({
          supabaseApiUrl: LOCAL_API_URL,
          databaseUrl: hostedDirectDbUrl(REF_A),
          allowedProjectRef: REF_A,
          allowRemoteTarget: "true",
          blockedProjectRefs: undefined,
        }),
      ).toThrow(SeedTargetNotAllowedError);
    });
  });

  describe("the remote path", () => {
    it("rejects a fully-agreeing remote target when SEED_ALLOW_REMOTE_TARGET is not set", () => {
      expect(() =>
        assertSeedTargetIsAllowed({
          supabaseApiUrl: hostedApiUrl(REF_A),
          databaseUrl: hostedDirectDbUrl(REF_A),
          allowedProjectRef: REF_A,
          allowRemoteTarget: undefined,
          blockedProjectRefs: undefined,
        }),
      ).toThrow(SeedTargetNotAllowedError);
    });

    it("rejects when SEED_ALLOW_REMOTE_TARGET is set to anything other than the literal string \"true\"", () => {
      expect(() =>
        assertSeedTargetIsAllowed({
          supabaseApiUrl: hostedApiUrl(REF_A),
          databaseUrl: hostedDirectDbUrl(REF_A),
          allowedProjectRef: REF_A,
          allowRemoteTarget: "1",
          blockedProjectRefs: undefined,
        }),
      ).toThrow(SeedTargetNotAllowedError);
    });

    it("accepts a fully-agreeing, explicitly opted-in remote target (direct connection)", () => {
      expect(() =>
        assertSeedTargetIsAllowed({
          supabaseApiUrl: hostedApiUrl(REF_A),
          databaseUrl: hostedDirectDbUrl(REF_A),
          allowedProjectRef: REF_A,
          allowRemoteTarget: "true",
          blockedProjectRefs: undefined,
        }),
      ).not.toThrow();
    });

    it("accepts a fully-agreeing, explicitly opted-in remote target (pooler connection)", () => {
      expect(() =>
        assertSeedTargetIsAllowed({
          supabaseApiUrl: hostedApiUrl(REF_A),
          databaseUrl: hostedPoolerDbUrl(REF_A),
          allowedProjectRef: REF_A,
          allowRemoteTarget: "true",
          blockedProjectRefs: undefined,
        }),
      ).not.toThrow();
    });

    it("documents the trust model's real limit: an opted-in, fully self-consistent remote target is accepted even though nothing here can know whether it's Production", () => {
      // Not a bug — the boundary of what three agreeing, operator-supplied
      // values plus one opt-in flag can ever prove from inside this process.
      expect(() =>
        assertSeedTargetIsAllowed({
          supabaseApiUrl: hostedApiUrl(REF_A),
          databaseUrl: hostedDirectDbUrl(REF_A),
          allowedProjectRef: REF_A,
          allowRemoteTarget: "true",
          blockedProjectRefs: undefined,
        }),
      ).not.toThrow();
    });

    it("NEGATIVE CONTROL: rejects an Auth/database mismatch that a ref-only guard would have passed", () => {
      const config = {
        supabaseApiUrl: hostedApiUrl(REF_A),
        databaseUrl: hostedDirectDbUrl(REF_B), // a different project than the Auth URL
        allowedProjectRef: REF_A,
        allowRemoteTarget: "true",
        blockedProjectRefs: undefined,
      };

      // A guard that checked only the Auth URL against the allowlist would
      // have passed this exact configuration:
      const apiClassification = classifySupabaseApiUrl(config.supabaseApiUrl);
      expect(apiClassification.kind === "hosted" && apiClassification.ref).toBe(config.allowedProjectRef);

      // The corrected guard additionally checks the database target and catches it.
      expect(() => assertSeedTargetIsAllowed(config)).toThrow(SeedTargetNotAllowedError);
      expect(() => assertSeedTargetIsAllowed(config)).toThrow(/do not match/);
    });

    it("rejects when the allowlist is missing even though the remote flag is set", () => {
      expect(() =>
        assertSeedTargetIsAllowed({
          supabaseApiUrl: hostedApiUrl(REF_A),
          databaseUrl: hostedDirectDbUrl(REF_A),
          allowedProjectRef: undefined,
          allowRemoteTarget: "true",
          blockedProjectRefs: undefined,
        }),
      ).toThrow(SeedTargetNotAllowedError);
    });

    it("rejects when the allowlist value doesn't match the agreeing Auth/database target", () => {
      expect(() =>
        assertSeedTargetIsAllowed({
          supabaseApiUrl: hostedApiUrl(REF_A),
          databaseUrl: hostedDirectDbUrl(REF_A),
          allowedProjectRef: REF_B,
          allowRemoteTarget: "true",
          blockedProjectRefs: undefined,
        }),
      ).toThrow(SeedTargetNotAllowedError);
    });

    it("rejects a malformed/whitespace-only allowlist value rather than treating it as unset-but-fine", () => {
      expect(() =>
        assertSeedTargetIsAllowed({
          supabaseApiUrl: hostedApiUrl(REF_A),
          databaseUrl: hostedDirectDbUrl(REF_A),
          allowedProjectRef: "   ",
          allowRemoteTarget: "true",
          blockedProjectRefs: undefined,
        }),
      ).toThrow(SeedTargetNotAllowedError);
    });

    it("never suggests a value to copy into the allowlist in any error message", () => {
      try {
        assertSeedTargetIsAllowed({
          supabaseApiUrl: hostedApiUrl(REF_A),
          databaseUrl: hostedDirectDbUrl(REF_A),
          allowedProjectRef: undefined,
          allowRemoteTarget: "true",
          blockedProjectRefs: undefined,
        });
        expect.unreachable("expected assertSeedTargetIsAllowed to throw");
      } catch (error) {
        const message = (error as Error).message;
        expect(message).not.toContain(REF_A);
        expect(message.toLowerCase()).not.toMatch(/set it to/);
      }
    });

    it("blocklist rejects an otherwise fully-agreeing, opted-in target, known or Production-like reference included", () => {
      expect(() =>
        assertSeedTargetIsAllowed({
          supabaseApiUrl: hostedApiUrl(REF_A),
          databaseUrl: hostedDirectDbUrl(REF_A),
          allowedProjectRef: REF_A,
          allowRemoteTarget: "true",
          blockedProjectRefs: REF_A,
        }),
      ).toThrow(SeedTargetNotAllowedError);
    });

    it("blocklist is checked case-insensitively and among multiple comma-separated entries", () => {
      expect(() =>
        assertSeedTargetIsAllowed({
          supabaseApiUrl: hostedApiUrl(REF_A),
          databaseUrl: hostedDirectDbUrl(REF_A),
          allowedProjectRef: REF_A,
          allowRemoteTarget: "true",
          blockedProjectRefs: `${REF_B}, ${REF_A.toUpperCase()}`,
        }),
      ).toThrow(SeedTargetNotAllowedError);
    });

    it("an unpopulated (empty-string) blocklist provides no protection on its own", () => {
      expect(() =>
        assertSeedTargetIsAllowed({
          supabaseApiUrl: hostedApiUrl(REF_A),
          databaseUrl: hostedDirectDbUrl(REF_A),
          allowedProjectRef: REF_A,
          allowRemoteTarget: "true",
          blockedProjectRefs: "",
        }),
      ).not.toThrow();
    });
  });

  describe("unknown targets", () => {
    it("rejects an unrecognized Auth URL even when the database and allowlist agree with each other", () => {
      expect(() =>
        assertSeedTargetIsAllowed({
          supabaseApiUrl: "https://my-company-dashboard.example.com",
          databaseUrl: hostedDirectDbUrl(REF_A),
          allowedProjectRef: REF_A,
          allowRemoteTarget: "true",
          blockedProjectRefs: undefined,
        }),
      ).toThrow(SeedTargetNotAllowedError);
    });

    it("rejects an unrecognized DATABASE_URL (e.g. a private-network address) even when the Auth URL and allowlist agree with each other", () => {
      expect(() =>
        assertSeedTargetIsAllowed({
          supabaseApiUrl: hostedApiUrl(REF_A),
          databaseUrl: "postgresql://postgres:pw@192.168.1.50:5432/db",
          allowedProjectRef: REF_A,
          allowRemoteTarget: "true",
          blockedProjectRefs: undefined,
        }),
      ).toThrow(SeedTargetNotAllowedError);
    });
  });
});

describe("real seed entry point (prisma/seed.ts) — synthetic values only, no real network target", () => {
  const seedScript = join(__dirname, "../../prisma/seed.ts");

  async function runSeed(env: Record<string, string | undefined>) {
    try {
      const { stdout, stderr } = await execFileAsync("npx", ["tsx", seedScript], {
        env: { ...process.env, ...env },
        timeout: 15_000,
      });
      return { stdout, stderr, failed: false };
    } catch (error) {
      const execError = error as { stdout?: string; stderr?: string };
      return { stdout: execError.stdout ?? "", stderr: execError.stderr ?? "", failed: true };
    }
  }

  const NETWORK_ERROR_PATTERN = /ENOTFOUND|ECONNREFUSED|AuthRetryableFetchError|fetch failed/;

  it("rejects before any network attempt when targets are remote and SEED_ALLOW_REMOTE_TARGET is unset", async () => {
    const result = await runSeed({
      NEXT_PUBLIC_SUPABASE_URL: hostedApiUrl(REF_A),
      DATABASE_URL: hostedDirectDbUrl(REF_A),
      SUPABASE_SERVICE_ROLE_KEY: "synthetic-not-a-real-key",
      SEED_ALLOWED_SUPABASE_PROJECT_REF: REF_A,
      SEED_ALLOW_REMOTE_TARGET: undefined,
    });
    expect(result.failed).toBe(true);
    expect(result.stderr).toContain("SeedTargetNotAllowedError");
    expect(result.stderr).not.toMatch(NETWORK_ERROR_PATTERN);
  }, 20_000);

  it("rejects before any network attempt when remote Auth and database targets disagree", async () => {
    const result = await runSeed({
      NEXT_PUBLIC_SUPABASE_URL: hostedApiUrl(REF_A),
      DATABASE_URL: hostedDirectDbUrl(REF_B),
      SUPABASE_SERVICE_ROLE_KEY: "synthetic-not-a-real-key",
      SEED_ALLOWED_SUPABASE_PROJECT_REF: REF_A,
      SEED_ALLOW_REMOTE_TARGET: "true",
    });
    expect(result.failed).toBe(true);
    expect(result.stderr).toContain("SeedTargetNotAllowedError");
    expect(result.stderr).not.toMatch(NETWORK_ERROR_PATTERN);
  }, 20_000);

  it("rejects before any network attempt when the database is local but Auth is remote", async () => {
    const result = await runSeed({
      NEXT_PUBLIC_SUPABASE_URL: hostedApiUrl(REF_A),
      DATABASE_URL: LOCAL_DB_URL,
      SUPABASE_SERVICE_ROLE_KEY: "synthetic-not-a-real-key",
      SEED_ALLOWED_SUPABASE_PROJECT_REF: REF_A,
      SEED_ALLOW_REMOTE_TARGET: "true",
    });
    expect(result.failed).toBe(true);
    expect(result.stderr).toContain("SeedTargetNotAllowedError");
    expect(result.stderr).not.toMatch(NETWORK_ERROR_PATTERN);
  }, 20_000);

  it("passes the guard for a fully-agreeing, opted-in remote target (and only then hits a real network attempt)", async () => {
    const result = await runSeed({
      NEXT_PUBLIC_SUPABASE_URL: hostedApiUrl(REF_A), // not a real Supabase project — fails at the network layer
      DATABASE_URL: hostedDirectDbUrl(REF_A),
      SUPABASE_SERVICE_ROLE_KEY: "synthetic-not-a-real-key",
      SEED_ALLOWED_SUPABASE_PROJECT_REF: REF_A,
      SEED_ALLOW_REMOTE_TARGET: "true",
    });
    expect(result.failed).toBe(true);
    expect(result.stderr).not.toContain("SeedTargetNotAllowedError");
    expect(result.stderr).toMatch(NETWORK_ERROR_PATTERN);
  }, 20_000);

  it("passes the guard for the fully-local target (no flags needed), and only then attempts a real local connection", async () => {
    const result = await runSeed({
      NEXT_PUBLIC_SUPABASE_URL: LOCAL_API_URL,
      DATABASE_URL: LOCAL_DB_URL,
      SUPABASE_SERVICE_ROLE_KEY: "synthetic-not-a-real-key",
      SEED_ALLOWED_SUPABASE_PROJECT_REF: undefined,
      SEED_ALLOW_REMOTE_TARGET: undefined,
    });
    // This fails only once past the guard, via a real attempt to reach
    // that exact loopback address — never via SeedTargetNotAllowedError
    // and never via any remote host. What that downstream failure looks
    // like is environment-dependent, not something this test controls or
    // should assume: if no local Supabase stack is running, the attempt
    // never completes a connection at all (ECONNREFUSED / "fetch
    // failed"); if a real local stack happens to already be running (as
    // it legitimately may be on a developer's own machine, independent
    // of this test), the real local GoTrue rejects this test's synthetic,
    // never-real SUPABASE_SERVICE_ROLE_KEY with its own auth error
    // (`bad_jwt`) instead — a real local connection, correctly reached by
    // following the exact classification this test exists to verify.
    // Either outcome equally proves the guard let a genuinely local
    // target through; asserting one specific failure shape over the
    // other would make this test depend on whatever happens to be
    // running on the developer's machine at the moment it's run, which
    // is not this test's own concern.
    expect(result.failed).toBe(true);
    expect(result.stderr).not.toContain("SeedTargetNotAllowedError");
    expect(result.stderr).toMatch(/ECONNREFUSED|fetch failed|bad_jwt/);
    expect(result.stderr).not.toContain(".supabase.co");
  }, 20_000);
});
