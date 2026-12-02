import { describe, expect, it, vi } from "vitest";
import {
  loadProductionEnv,
  resolvePrismaArgs,
  runProductionPrismaCommand,
  parseSupabaseProjectRef,
  verifyProjectReferences,
  SUPPORTED_COMMANDS,
  PRODUCTION_ENV_FILENAME,
  PRODUCTION_PROJECT_REF_VAR,
} from "../../scripts/prisma-production.mjs";

/**
 * Pre-Launch Audit F2 (Prisma CLI env-loading ambiguity) hardening,
 * extended by Database Environment Safety Phase 2 — covers
 * scripts/prisma-production.mjs entirely through dependency injection. No
 * real .env.production.db.local, no real database, and no real child
 * process is ever touched here — every fixture below is a synthetic
 * sentinel value, never a real credential shape. Every test below passes
 * its own explicit `envFilePath` (never relying on the real default), so
 * only the one dedicated test right below actually asserts what that
 * default filename is.
 */

describe("PRODUCTION_ENV_FILENAME", () => {
  it("is .env.production.db.local, never .env.production.local — that filename is one of Next.js's own reserved, auto-loaded env-file names (see this script's own header comment, part 2)", () => {
    expect(PRODUCTION_ENV_FILENAME).toBe(".env.production.db.local");
  });
});

const SENTINEL_DATABASE_URL = "postgres://sentinel-db-value";
const SENTINEL_DIRECT_URL = "postgres://sentinel-direct-value";
const STALE_DATABASE_URL = "postgres://stale-inherited-database-value";
const STALE_DIRECT_URL = "postgres://stale-inherited-direct-value";

// A fabricated project reference and two fabricated, differently-shaped
// (pooler vs. direct) connection strings that both identify it — real
// Supabase connection-string shapes (confirmed against Supabase's own
// "Connect to your database" and "Supavisor FAQ" docs), never real
// credentials. Used only by the target-verification tests below; the
// loadProductionEnv-level tests above never parse their values as URLs
// at all, so they're untouched by any of this.
const FAKE_PROJECT_REF = "sentinelref1234567890";
const FAKE_POOLED_DATABASE_URL = `postgres://postgres.${FAKE_PROJECT_REF}:fake-pw@aws-0-us-east-1.pooler.supabase.com:6543/postgres`;
const FAKE_POOLED_DIRECT_URL = `postgres://postgres.${FAKE_PROJECT_REF}:fake-pw@aws-0-us-east-1.pooler.supabase.com:5432/postgres`;
const FAKE_DIRECT_FORM_URL = `postgres://postgres:fake-pw@db.${FAKE_PROJECT_REF}.supabase.co:5432/postgres`;
const OTHER_FAKE_PROJECT_REF = "differentref0987654321";
const FAKE_OTHER_PROJECT_URL = `postgres://postgres.${OTHER_FAKE_PROJECT_REF}:fake-pw@aws-0-us-east-1.pooler.supabase.com:6543/postgres`;

function fakeFs(fileContent: string | null) {
  return {
    fileExists: vi.fn(() => fileContent !== null),
    readFile: vi.fn(() => {
      if (fileContent === null) throw new Error("readFile called on a nonexistent file");
      return fileContent;
    }),
  };
}

describe("loadProductionEnv", () => {
  it("A: production-file values win over conflicting inherited (stale) values", () => {
    const { fileExists, readFile } = fakeFs(
      `DATABASE_URL=${SENTINEL_DATABASE_URL}\nDIRECT_URL=${SENTINEL_DIRECT_URL}\n`,
    );
    const inheritedEnv = {
      DATABASE_URL: STALE_DATABASE_URL,
      DIRECT_URL: STALE_DIRECT_URL,
      PATH: "/usr/bin",
    };

    const result = loadProductionEnv({ envFilePath: "/fake/.env.production.local", inheritedEnv, fileExists, readFile });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok:true");
    expect(result.env.DATABASE_URL).toBe(SENTINEL_DATABASE_URL);
    expect(result.env.DIRECT_URL).toBe(SENTINEL_DIRECT_URL);
    // Non-conflicting inherited entries are preserved, not dropped.
    expect(result.env.PATH).toBe("/usr/bin");
  });

  it("B: fails when the production env file does not exist, before ever reading it", () => {
    const { fileExists, readFile } = fakeFs(null);

    const result = loadProductionEnv({
      envFilePath: "/fake/.env.production.local",
      inheritedEnv: {},
      fileExists,
      readFile,
    });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected ok:false");
    expect(result.error).toContain("/fake/.env.production.local");
    expect(readFile).not.toHaveBeenCalled();
  });

  it("C: fails when DIRECT_URL is absent from the production file", () => {
    const { fileExists, readFile } = fakeFs(`DATABASE_URL=${SENTINEL_DATABASE_URL}\n`);

    const result = loadProductionEnv({ envFilePath: "/fake/.env.production.local", inheritedEnv: {}, fileExists, readFile });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected ok:false");
    expect(result.error).toContain("DIRECT_URL");
    expect(result.error).not.toContain("DATABASE_URL:");
  });

  it("D: fails when DATABASE_URL is absent from the production file", () => {
    const { fileExists, readFile } = fakeFs(`DIRECT_URL=${SENTINEL_DIRECT_URL}\n`);

    const result = loadProductionEnv({ envFilePath: "/fake/.env.production.local", inheritedEnv: {}, fileExists, readFile });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected ok:false");
    expect(result.error).toContain("DATABASE_URL");
  });

  it("F: no error message ever contains a sentinel credential value", () => {
    const missingBoth = loadProductionEnv({
      envFilePath: "/fake/.env.production.local",
      inheritedEnv: {},
      ...fakeFs(""),
    });
    expect(missingBoth.ok).toBe(false);
    if (missingBoth.ok) throw new Error("expected ok:false");
    expect(missingBoth.error).not.toContain(SENTINEL_DATABASE_URL);
    expect(missingBoth.error).not.toContain(SENTINEL_DIRECT_URL);
    expect(missingBoth.error).not.toContain(STALE_DATABASE_URL);
    expect(missingBoth.error).not.toContain(STALE_DIRECT_URL);

    const missingFileError = loadProductionEnv({
      envFilePath: "/fake/.env.production.local",
      inheritedEnv: { DATABASE_URL: STALE_DATABASE_URL, DIRECT_URL: STALE_DIRECT_URL },
      ...fakeFs(null),
    }).error;
    expect(missingFileError).not.toContain(STALE_DATABASE_URL);
    expect(missingFileError).not.toContain(STALE_DIRECT_URL);
  });
});

describe("resolvePrismaArgs", () => {
  it("maps 'status' and 'deploy' to the exact, narrow prisma argv", () => {
    expect(resolvePrismaArgs("status")).toEqual({ ok: true, args: ["migrate", "status"] });
    expect(resolvePrismaArgs("deploy")).toEqual({ ok: true, args: ["migrate", "deploy"] });
  });

  it("E: rejects any command outside the narrow supported set — never a passthrough", () => {
    for (const bad of ["reset", "dev", "db push", "", undefined, "status; rm -rf /"]) {
      const result = resolvePrismaArgs(bad as string);
      expect(result.ok, `expected "${bad}" to be rejected`).toBe(false);
    }
  });

  it("the supported command set is exactly {status, deploy} — no more, no fewer", () => {
    expect(Object.keys(SUPPORTED_COMMANDS).sort()).toEqual(["deploy", "status"]);
  });
});

describe("parseSupabaseProjectRef", () => {
  it("matches a direct connection, extracting the ref from the hostname", () => {
    expect(parseSupabaseProjectRef(FAKE_DIRECT_FORM_URL)).toEqual({ ok: true, ref: FAKE_PROJECT_REF, shape: "direct", dbName: "postgres" });
  });

  it("matches a session-pooler connection (port 5432), extracting the ref from the username", () => {
    expect(parseSupabaseProjectRef(FAKE_POOLED_DIRECT_URL)).toEqual({ ok: true, ref: FAKE_PROJECT_REF, shape: "pooler", dbName: "postgres" });
  });

  it("matches a transaction-pooler connection (port 6543) the identical way — port never affects identity", () => {
    expect(parseSupabaseProjectRef(FAKE_POOLED_DATABASE_URL)).toEqual({ ok: true, ref: FAKE_PROJECT_REF, shape: "pooler", dbName: "postgres" });
  });

  it("matches a custom role through the shared pooler (<role>.<ref>, not postgres.<ref>)", () => {
    const customRoleUrl = `postgres://reporting_role.${FAKE_PROJECT_REF}:fake-pw@aws-0-us-east-1.pooler.supabase.com:6543/postgres`;
    expect(parseSupabaseProjectRef(customRoleUrl)).toEqual({ ok: true, ref: FAKE_PROJECT_REF, shape: "pooler", dbName: "postgres" });
  });

  it("decodes a URL-encoded username before splitting it, rather than matching against the raw encoded form", () => {
    // "role name" (a space) percent-encoded, still followed by .<ref>.
    const encodedUrl = `postgres://role%20name.${FAKE_PROJECT_REF}:fake-pw@aws-0-us-east-1.pooler.supabase.com:6543/postgres`;
    expect(parseSupabaseProjectRef(encodedUrl)).toEqual({ ok: true, ref: FAKE_PROJECT_REF, shape: "pooler", dbName: "postgres" });
  });

  it("rejects a pooler username with a malformed percent-escape rather than using it raw", () => {
    const malformed = `postgres://postgres.${FAKE_PROJECT_REF}%ZZ:fake-pw@aws-0-us-east-1.pooler.supabase.com:6543/postgres`;
    const result = parseSupabaseProjectRef(malformed);
    expect(result.ok).toBe(false);
  });

  it("rejects a pooler username with no role separator at all — never guesses the whole username is the ref", () => {
    const noDot = `postgres://${FAKE_PROJECT_REF}:fake-pw@aws-0-us-east-1.pooler.supabase.com:6543/postgres`;
    const result = parseSupabaseProjectRef(noDot);
    expect(result.ok).toBe(false);
  });

  it("rejects a pooler username with more than one separator — ambiguous, never guesses which segment is the ref", () => {
    const twoDots = `postgres://postgres.extra.${FAKE_PROJECT_REF}:fake-pw@aws-0-us-east-1.pooler.supabase.com:6543/postgres`;
    const result = parseSupabaseProjectRef(twoDots);
    expect(result.ok).toBe(false);
  });

  it("rejects a hostname that is neither the direct nor the pooler shape", () => {
    const unknownHost = `postgres://postgres:fake-pw@some-other-host.example.com:5432/postgres`;
    const result = parseSupabaseProjectRef(unknownHost);
    expect(result.ok).toBe(false);
  });

  it("rejects a missing connection URL", () => {
    expect(parseSupabaseProjectRef(undefined).ok).toBe(false);
    expect(parseSupabaseProjectRef("").ok).toBe(false);
  });

  it("rejects a malformed URL rather than throwing", () => {
    expect(parseSupabaseProjectRef("not a url at all").ok).toBe(false);
  });

  it("rejects an extracted reference containing characters outside the recognized shape", () => {
    const weirdRef = `postgres://postgres.not-a-real-ref!@aws-0-us-east-1.pooler.supabase.com:6543/postgres`;
    expect(parseSupabaseProjectRef(weirdRef).ok).toBe(false);
  });

  it("never includes the password or full username in a returned error", () => {
    const withSecret = `postgres://postgres.${FAKE_PROJECT_REF}:very-secret-password@some-other-host.example.com:5432/postgres`;
    const result = parseSupabaseProjectRef(withSecret);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).not.toContain("very-secret-password");
      expect(result.error).not.toContain(withSecret);
    }
  });

  // A `?host=` query parameter overrides the URL's own authority-section
  // hostname entirely for this app's actual Postgres driver — confirmed
  // directly against the installed pg-connection-string/pg, not assumed.
  // These tests prove the override is what's actually checked, closing
  // the exact bypass a hostname-only check would otherwise have.
  describe("`?host=` query parameter override (the real Postgres driver's own precedence)", () => {
    it("uses the override, not the authority hostname, when both are present and well-formed", () => {
      const overrideToDifferentProject = `postgres://postgres.${FAKE_PROJECT_REF}:fake-pw@aws-0-us-east-1.pooler.supabase.com:6543/postgres?host=db.${OTHER_FAKE_PROJECT_REF}.supabase.co`;
      // The AUTHORITY section names FAKE_PROJECT_REF; the override names
      // OTHER_FAKE_PROJECT_REF. The override must win.
      expect(parseSupabaseProjectRef(overrideToDifferentProject)).toEqual({
        ok: true,
        ref: OTHER_FAKE_PROJECT_REF,
        shape: "direct",
        dbName: "postgres",
      });
    });

    it("closes the exact bypass: an authority hostname that looks like the expected project, with an override pointing somewhere unrecognized, is refused — never silently passed on the misleading authority value", () => {
      const lookLegitimateButOverridden = `postgres://postgres.${FAKE_PROJECT_REF}:fake-pw@aws-0-us-east-1.pooler.supabase.com:6543/postgres?host=attacker-controlled.example.com`;
      const result = parseSupabaseProjectRef(lookLegitimateButOverridden);
      expect(result.ok).toBe(false);
    });

    it("falls back to the authority hostname when the `host` parameter is absent or empty — ordinary connection strings are unaffected", () => {
      const noOverride = parseSupabaseProjectRef(FAKE_POOLED_DIRECT_URL);
      expect(noOverride).toEqual({ ok: true, ref: FAKE_PROJECT_REF, shape: "pooler", dbName: "postgres" });

      const emptyOverride = `${FAKE_POOLED_DIRECT_URL}?host=`;
      expect(parseSupabaseProjectRef(emptyOverride)).toEqual({ ok: true, ref: FAKE_PROJECT_REF, shape: "pooler", dbName: "postgres" });
    });

    it("refuses a `host` parameter naming more than one host (Postgres's own comma-separated multi-host syntax) rather than guessing which one", () => {
      const multiHost = `postgres://postgres.${FAKE_PROJECT_REF}:fake-pw@aws-0-us-east-1.pooler.supabase.com:6543/postgres?host=db.${FAKE_PROJECT_REF}.supabase.co,evil.example.com`;
      expect(parseSupabaseProjectRef(multiHost).ok).toBe(false);
    });

    it("an unrelated query parameter (e.g. sslmode) never affects the result", () => {
      const withUnrelatedParam = `${FAKE_POOLED_DIRECT_URL}?sslmode=require`;
      expect(parseSupabaseProjectRef(withUnrelatedParam)).toEqual({ ok: true, ref: FAKE_PROJECT_REF, shape: "pooler", dbName: "postgres" });
    });

    it("refuses a duplicate `host` parameter outright, even when both occurrences are identical — URLSearchParams.get()'s first-wins default does not match the real driver's last-wins behavior, confirmed empirically, so any duplicate is treated as ambiguous rather than resolved by inference", () => {
      const duplicateDifferent = `${FAKE_POOLED_DIRECT_URL}?host=first.example.com&host=second.example.com`;
      expect(parseSupabaseProjectRef(duplicateDifferent).ok).toBe(false);

      const duplicateSame = `${FAKE_POOLED_DIRECT_URL}?host=first.example.com&host=first.example.com`;
      expect(parseSupabaseProjectRef(duplicateSame).ok).toBe(false);
    });
  });

  // A `?user=` query parameter is refused outright whenever present on a
  // pooler-shaped URL — not resolved to an override, unlike `?host=`.
  // Confirmed directly against a local (non-production) Postgres: `pg`
  // (DATABASE_URL's own driver) honored a `?user=` override and failed
  // authenticating as that (nonexistent) role, while this installed
  // Prisma version's migration engine (DIRECT_URL) ignored the override
  // entirely and succeeded as the authority username instead. Since this
  // one function is shared by both URLs, resolving `?user=` to either
  // precedence would be silently wrong for whichever path doesn't
  // actually behave that way — so its mere presence is refused.
  describe("`?user=` query parameter on a pooled connection (refused outright — confirmed real divergence between the two paths)", () => {
    it("refuses a pooler URL carrying a `?user=` parameter at all, even when its value would otherwise look like a valid, matching reference", () => {
      const withUserParam = `postgres://postgres.${FAKE_PROJECT_REF}:fake-pw@aws-0-us-east-1.pooler.supabase.com:6543/postgres?user=postgres.${FAKE_PROJECT_REF}`;
      expect(parseSupabaseProjectRef(withUserParam).ok).toBe(false);
    });

    it("refuses a pooler URL whose `?user=` points to a different project too — presence alone is refused, not merely a mismatch", () => {
      const withDifferentUserParam = `postgres://postgres.${FAKE_PROJECT_REF}:fake-pw@aws-0-us-east-1.pooler.supabase.com:6543/postgres?user=postgres.${OTHER_FAKE_PROJECT_REF}`;
      expect(parseSupabaseProjectRef(withDifferentUserParam).ok).toBe(false);
    });

    it("uses the authority username normally when `user` is absent — ordinary pooler connection strings are unaffected", () => {
      expect(parseSupabaseProjectRef(FAKE_POOLED_DIRECT_URL)).toEqual({ ok: true, ref: FAKE_PROJECT_REF, shape: "pooler", dbName: "postgres" });
    });

    it("has no effect on a direct (non-pooler) connection — direct-shape identity comes from the hostname, never the username, so `?user=` there is simply irrelevant rather than refused", () => {
      const directWithUserParam = `${FAKE_DIRECT_FORM_URL}?user=postgres.${OTHER_FAKE_PROJECT_REF}`;
      expect(parseSupabaseProjectRef(directWithUserParam)).toEqual({ ok: true, ref: FAKE_PROJECT_REF, shape: "direct", dbName: "postgres" });
    });
  });

  // No explicit database path is refused outright, never resolved to an
  // empty string. Confirmed empirically, directly: constructing pg's own
  // ConnectionParameters from a pathless URL defaults the effective
  // database to the CONNECTING USERNAME, while this installed Prisma
  // version's migration engine defaults its own reported datasource name
  // to a fixed "postgres" regardless of username — two different
  // defaults, so no single one is safe to assume for a function shared
  // by both DIRECT_URL and DATABASE_URL.
  describe("no explicit database path (refused outright — confirmed real divergence between the two paths)", () => {
    it("rejects a pooler URL with no path at all", () => {
      const noPath = `postgres://postgres.${FAKE_PROJECT_REF}:fake-pw@aws-0-us-east-1.pooler.supabase.com:6543`;
      expect(parseSupabaseProjectRef(noPath).ok).toBe(false);
    });

    it("rejects a direct URL with no path at all", () => {
      const noPath = `postgres://postgres:fake-pw@db.${FAKE_PROJECT_REF}.supabase.co:5432`;
      expect(parseSupabaseProjectRef(noPath).ok).toBe(false);
    });

    it("rejects a trailing slash with no database name, the same as no path at all", () => {
      const trailingSlashOnly = `postgres://postgres.${FAKE_PROJECT_REF}:fake-pw@aws-0-us-east-1.pooler.supabase.com:6543/`;
      expect(parseSupabaseProjectRef(trailingSlashOnly).ok).toBe(false);
    });

    it("rejects a pathless URL even when a query string is present (no path component at all, not an empty one)", () => {
      const noPathWithQuery = `postgres://postgres.${FAKE_PROJECT_REF}:fake-pw@aws-0-us-east-1.pooler.supabase.com:6543?sslmode=require`;
      expect(parseSupabaseProjectRef(noPathWithQuery).ok).toBe(false);
    });

    it("still accepts an explicit, non-empty database name normally — the fix narrows only the empty case", () => {
      expect(parseSupabaseProjectRef(FAKE_POOLED_DIRECT_URL)).toEqual({ ok: true, ref: FAKE_PROJECT_REF, shape: "pooler", dbName: "postgres" });
    });

    it("never includes the password or full URL in the error for a pathless connection string", () => {
      const noPathWithSecret = `postgres://postgres.${FAKE_PROJECT_REF}:very-secret-password@aws-0-us-east-1.pooler.supabase.com:6543`;
      const result = parseSupabaseProjectRef(noPathWithSecret);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).not.toContain("very-secret-password");
        expect(result.error).not.toContain(noPathWithSecret);
      }
    });
  });

  // Only a single, unencoded, plain-identifier path segment is accepted
  // as a database name — confirmed, not merely cautious, that decoding
  // the raw path produces a real false match: a DIRECT_URL path of
  // "/my%2Fdb" and a DATABASE_URL path of "/my/db" both decode to
  // "my/db" and would compare equal, yet neither pg
  // (ConnectionParameters.database) nor the installed migration engine
  // ever decodes the path — their real values ("my%2Fdb" vs. "my/db")
  // are different strings. A literal (unencoded) multi-segment path was
  // separately confirmed to behave identically on both real paths, but
  // is still rejected here as outside the single documented Supabase
  // format, by design — a smaller supported surface over accumulating
  // case-by-case exceptions.
  describe("database-path format is strict — percent-encoding, malformed escapes, and multiple segments are all rejected, never normalized", () => {
    it("rejects a percent-encoded separator in the database path rather than decoding it", () => {
      const encodedSlash = `postgres://postgres.${FAKE_PROJECT_REF}:fake-pw@aws-0-us-east-1.pooler.supabase.com:6543/my%2Fdb`;
      expect(parseSupabaseProjectRef(encodedSlash).ok).toBe(false);
    });

    it("closes the exact demonstrated false match: an encoded-slash DIRECT_URL path and a literal-slash DATABASE_URL path no longer compare equal — both are now individually rejected instead", () => {
      const direct = `postgres://postgres.${FAKE_PROJECT_REF}:fake-pw@aws-0-us-east-1.pooler.supabase.com:6543/my%2Fdb`;
      const database = `postgres://postgres.${FAKE_PROJECT_REF}:fake-pw@aws-0-us-east-1.pooler.supabase.com:5432/my/db`;
      const directResult = parseSupabaseProjectRef(direct);
      const databaseResult = parseSupabaseProjectRef(database);
      expect(directResult.ok).toBe(false);
      expect(databaseResult.ok).toBe(false);
    });

    it("rejects a malformed percent-escape in the database path rather than silently keeping it raw", () => {
      const malformed = `postgres://postgres.${FAKE_PROJECT_REF}:fake-pw@aws-0-us-east-1.pooler.supabase.com:6543/my%ZZdb`;
      expect(parseSupabaseProjectRef(malformed).ok).toBe(false);
    });

    it("rejects a literal multi-segment database path, even though it was confirmed to behave identically on both real drivers — the supported format is deliberately narrower than that", () => {
      const multiSegment = `postgres://postgres.${FAKE_PROJECT_REF}:fake-pw@aws-0-us-east-1.pooler.supabase.com:6543/my/db`;
      expect(parseSupabaseProjectRef(multiSegment).ok).toBe(false);
    });

    it("rejects other non-identifier characters in the database path (e.g. a semicolon)", () => {
      const withSemicolon = `postgres://postgres.${FAKE_PROJECT_REF}:fake-pw@aws-0-us-east-1.pooler.supabase.com:6543/postgres;drop`;
      expect(parseSupabaseProjectRef(withSemicolon).ok).toBe(false);
    });

    it("still accepts the ordinary documented Supabase default name, and ordinary identifier names with underscores or hyphens", () => {
      expect(parseSupabaseProjectRef(FAKE_POOLED_DIRECT_URL)).toEqual({ ok: true, ref: FAKE_PROJECT_REF, shape: "pooler", dbName: "postgres" });
      const customName = `postgres://postgres.${FAKE_PROJECT_REF}:fake-pw@aws-0-us-east-1.pooler.supabase.com:6543/my_custom-db`;
      expect(parseSupabaseProjectRef(customName)).toEqual({ ok: true, ref: FAKE_PROJECT_REF, shape: "pooler", dbName: "my_custom-db" });
    });

    it("never includes the password or full URL in the error for a rejected database-path format", () => {
      const withSecret = `postgres://postgres.${FAKE_PROJECT_REF}:very-secret-password@aws-0-us-east-1.pooler.supabase.com:6543/my%2Fdb`;
      const result = parseSupabaseProjectRef(withSecret);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).not.toContain("very-secret-password");
        expect(result.error).not.toContain(withSecret);
      }
    });
  });
});

describe("verifyProjectReferences", () => {
  it("passes when DIRECT_URL, DATABASE_URL, and the expected reference all identify the same project, even in different connection shapes (direct vs. pooler)", () => {
    const env = {
      DIRECT_URL: FAKE_DIRECT_FORM_URL,
      DATABASE_URL: FAKE_POOLED_DATABASE_URL,
      [PRODUCTION_PROJECT_REF_VAR]: FAKE_PROJECT_REF,
    };
    expect(verifyProjectReferences({ env })).toEqual({ ok: true });
  });

  it("fails closed when DIRECT_URL and DATABASE_URL identify different projects (split-brain), even if one happens to match the expected reference", () => {
    const env = {
      DIRECT_URL: FAKE_POOLED_DIRECT_URL,
      DATABASE_URL: FAKE_OTHER_PROJECT_URL,
      [PRODUCTION_PROJECT_REF_VAR]: FAKE_PROJECT_REF,
    };
    const result = verifyProjectReferences({ env });
    expect(result.ok).toBe(false);
  });

  it("fails closed when both URLs agree with each other but not with the operator's expected reference", () => {
    const env = {
      DIRECT_URL: FAKE_OTHER_PROJECT_URL,
      DATABASE_URL: FAKE_OTHER_PROJECT_URL,
      [PRODUCTION_PROJECT_REF_VAR]: FAKE_PROJECT_REF,
    };
    const result = verifyProjectReferences({ env });
    expect(result.ok).toBe(false);
  });

  it("fails closed when DIRECT_URL and DATABASE_URL identify the SAME project but different database names — matching project references alone do not establish that migrations and the application target the same database", () => {
    const env = {
      DIRECT_URL: `postgres://postgres:fake-pw@db.${FAKE_PROJECT_REF}.supabase.co:5432/direct_only_db`,
      DATABASE_URL: FAKE_POOLED_DATABASE_URL, // path is "postgres"
      [PRODUCTION_PROJECT_REF_VAR]: FAKE_PROJECT_REF,
    };
    const result = verifyProjectReferences({ env });
    expect(result.ok).toBe(false);
  });

  it("passes when both URLs use a differently-cased but equal database name only if the path segments are literally equal — path comparison is exact, not case-normalized (database names ARE case-sensitive in Postgres, unlike hostnames)", () => {
    const env = {
      DIRECT_URL: `postgres://postgres:fake-pw@db.${FAKE_PROJECT_REF}.supabase.co:5432/Postgres`,
      DATABASE_URL: FAKE_POOLED_DATABASE_URL, // path is "postgres", lowercase
      [PRODUCTION_PROJECT_REF_VAR]: FAKE_PROJECT_REF,
    };
    const result = verifyProjectReferences({ env });
    expect(result.ok).toBe(false);
  });

  it("fails closed when the expected-reference variable is entirely absent — never silently skipped", () => {
    const env = { DIRECT_URL: FAKE_POOLED_DIRECT_URL, DATABASE_URL: FAKE_POOLED_DATABASE_URL };
    const result = verifyProjectReferences({ env });
    expect(result.ok).toBe(false);
  });

  it("fails closed when either URL is ambiguous or unsupported, rather than skipping that check", () => {
    const env = {
      DIRECT_URL: "postgres://postgres:pw@unrecognized-host.example.com:5432/postgres",
      DATABASE_URL: FAKE_POOLED_DATABASE_URL,
      [PRODUCTION_PROJECT_REF_VAR]: FAKE_PROJECT_REF,
    };
    const result = verifyProjectReferences({ env });
    expect(result.ok).toBe(false);
  });

  it("fails closed when DIRECT_URL has no explicit database path, even though its project reference matches everything else exactly", () => {
    const env = {
      DIRECT_URL: `postgres://postgres.${FAKE_PROJECT_REF}:fake-pw@aws-0-us-east-1.pooler.supabase.com:5432`,
      DATABASE_URL: FAKE_POOLED_DATABASE_URL,
      [PRODUCTION_PROJECT_REF_VAR]: FAKE_PROJECT_REF,
    };
    const result = verifyProjectReferences({ env });
    expect(result.ok).toBe(false);
  });

  it("fails closed when DATABASE_URL has no explicit database path, even though its project reference matches everything else exactly", () => {
    const env = {
      DIRECT_URL: FAKE_POOLED_DIRECT_URL,
      DATABASE_URL: `postgres://postgres.${FAKE_PROJECT_REF}:fake-pw@aws-0-us-east-1.pooler.supabase.com:6543`,
      [PRODUCTION_PROJECT_REF_VAR]: FAKE_PROJECT_REF,
    };
    const result = verifyProjectReferences({ env });
    expect(result.ok).toBe(false);
  });

  it("fails closed when BOTH URLs have no explicit database path — two empty values must never be treated as a match", () => {
    const env = {
      DIRECT_URL: `postgres://postgres.${FAKE_PROJECT_REF}:fake-pw@aws-0-us-east-1.pooler.supabase.com:5432`,
      DATABASE_URL: `postgres://postgres.${FAKE_PROJECT_REF}:fake-pw@aws-0-us-east-1.pooler.supabase.com:6543`,
      [PRODUCTION_PROJECT_REF_VAR]: FAKE_PROJECT_REF,
    };
    const result = verifyProjectReferences({ env });
    expect(result.ok).toBe(false);
  });

  it("fails closed on the demonstrated encoded-path false match — an encoded-slash DIRECT_URL path and a literal-slash DATABASE_URL path no longer decode to the same comparison value", () => {
    const env = {
      DIRECT_URL: `postgres://postgres.${FAKE_PROJECT_REF}:fake-pw@aws-0-us-east-1.pooler.supabase.com:6543/my%2Fdb`,
      DATABASE_URL: `postgres://postgres.${FAKE_PROJECT_REF}:fake-pw@aws-0-us-east-1.pooler.supabase.com:5432/my/db`,
      [PRODUCTION_PROJECT_REF_VAR]: FAKE_PROJECT_REF,
    };
    const result = verifyProjectReferences({ env });
    expect(result.ok).toBe(false);
  });

  it("never includes a password, full URL, or full username in any error, only bare reference strings", () => {
    const env = {
      DIRECT_URL: `postgres://postgres.${FAKE_PROJECT_REF}:super-secret@aws-0-us-east-1.pooler.supabase.com:5432/postgres`,
      DATABASE_URL: `postgres://postgres.${OTHER_FAKE_PROJECT_REF}:another-secret@aws-0-us-east-1.pooler.supabase.com:6543/postgres`,
      [PRODUCTION_PROJECT_REF_VAR]: FAKE_PROJECT_REF,
    };
    const result = verifyProjectReferences({ env });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).not.toContain("super-secret");
      expect(result.error).not.toContain("another-secret");
      expect(result.error).not.toContain("postgres.");
      expect(result.error).not.toContain("aws-0-us-east-1.pooler.supabase.com");
    }
  });
});

describe("runProductionPrismaCommand — full orchestration via dependency injection", () => {
  function baseDeps(fileContent: string | null, extraInheritedEnv: Record<string, string> = {}) {
    const { fileExists, readFile } = fakeFs(fileContent);
    const spawn = vi.fn();
    // NODE_ENV is only here to satisfy NodeJS.ProcessEnv's shape (inferred
    // for runProductionPrismaCommand's inheritedEnv parameter from its own
    // `= process.env` default) — not itself part of what any test asserts.
    const inheritedEnv: NodeJS.ProcessEnv = { NODE_ENV: "test", ...extraInheritedEnv };
    return { fileExists, readFile, spawn, inheritedEnv };
  }

  it("happy path: spawns the repository-local Prisma CLI exactly once, with the merged env and the exact mapped argv, and never on the shell's PATH", () => {
    const { fileExists, readFile, spawn, inheritedEnv } = baseDeps(
      `DATABASE_URL=${FAKE_POOLED_DATABASE_URL}\nDIRECT_URL=${FAKE_POOLED_DIRECT_URL}\n${PRODUCTION_PROJECT_REF_VAR}=${FAKE_PROJECT_REF}\n`,
      { DATABASE_URL: STALE_DATABASE_URL, DIRECT_URL: STALE_DIRECT_URL },
    );

    const result = runProductionPrismaCommand({
      command: "status",
      repoRoot: "/fake/repo",
      envFilePath: "/fake/repo/.env.production.local",
      inheritedEnv,
      fileExists,
      readFile,
      spawn,
      prismaCliPath: "/fake/repo/node_modules/prisma/build/index.js",
      execPath: "/fake/node",
    });

    expect(result).toEqual({ ok: true, exitCode: 0 });
    expect(spawn).toHaveBeenCalledTimes(1);
    const [bin, args, options] = spawn.mock.calls[0];
    expect(bin).toBe("/fake/node");
    expect(args).toEqual(["/fake/repo/node_modules/prisma/build/index.js", "migrate", "status"]);
    expect(options.cwd).toBe("/fake/repo");
    expect(options.env.DATABASE_URL).toBe(FAKE_POOLED_DATABASE_URL);
    expect(options.env.DIRECT_URL).toBe(FAKE_POOLED_DIRECT_URL);
  });

  it("target-verification gate: never spawns Prisma when DIRECT_URL and DATABASE_URL identify different projects, even though both required variables are present", () => {
    const { fileExists, readFile, spawn, inheritedEnv } = baseDeps(
      `DATABASE_URL=${FAKE_OTHER_PROJECT_URL}\nDIRECT_URL=${FAKE_POOLED_DIRECT_URL}\n${PRODUCTION_PROJECT_REF_VAR}=${FAKE_PROJECT_REF}\n`,
    );

    const result = runProductionPrismaCommand({
      command: "deploy",
      repoRoot: "/fake/repo",
      envFilePath: "/fake/repo/.env.production.local",
      inheritedEnv,
      fileExists,
      readFile,
      spawn,
    });

    expect(result.ok).toBe(false);
    expect(result.exitCode).toBe(1);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("target-verification gate: never spawns Prisma when DIRECT_URL carries a duplicate `host` query parameter, even though every variable is otherwise present and well-formed", () => {
    const ambiguousDirectUrl = `${FAKE_POOLED_DIRECT_URL}?host=first.example.com&host=second.example.com`;
    const { fileExists, readFile, spawn, inheritedEnv } = baseDeps(
      `DATABASE_URL=${FAKE_POOLED_DATABASE_URL}\nDIRECT_URL=${ambiguousDirectUrl}\n${PRODUCTION_PROJECT_REF_VAR}=${FAKE_PROJECT_REF}\n`,
    );

    const result = runProductionPrismaCommand({
      command: "deploy",
      repoRoot: "/fake/repo",
      envFilePath: "/fake/repo/.env.production.local",
      inheritedEnv,
      fileExists,
      readFile,
      spawn,
    });

    expect(result.ok).toBe(false);
    expect(result.exitCode).toBe(1);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("target-verification gate: never spawns Prisma when DATABASE_URL carries a `?user=` parameter at all, even though its authority username otherwise matches the expected project exactly", () => {
    const withUserParam = `postgres://postgres.${FAKE_PROJECT_REF}:fake-pw@aws-0-us-east-1.pooler.supabase.com:6543/postgres?user=postgres.${FAKE_PROJECT_REF}`;
    const { fileExists, readFile, spawn, inheritedEnv } = baseDeps(
      `DATABASE_URL=${withUserParam}\nDIRECT_URL=${FAKE_POOLED_DIRECT_URL}\n${PRODUCTION_PROJECT_REF_VAR}=${FAKE_PROJECT_REF}\n`,
    );

    const result = runProductionPrismaCommand({
      command: "deploy",
      repoRoot: "/fake/repo",
      envFilePath: "/fake/repo/.env.production.local",
      inheritedEnv,
      fileExists,
      readFile,
      spawn,
    });

    // The two real paths (pg vs. the migration engine) were confirmed to
    // disagree on whether `?user=` is honored at all — so its mere
    // presence is refused here regardless of what value it carries.
    expect(result.ok).toBe(false);
    expect(result.exitCode).toBe(1);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("target-verification gate: never spawns Prisma when DIRECT_URL and DATABASE_URL identify the same project but different database names", () => {
    const directToOtherDb = `postgres://postgres:fake-pw@db.${FAKE_PROJECT_REF}.supabase.co:5432/direct_only_db`;
    const { fileExists, readFile, spawn, inheritedEnv } = baseDeps(
      `DATABASE_URL=${FAKE_POOLED_DATABASE_URL}\nDIRECT_URL=${directToOtherDb}\n${PRODUCTION_PROJECT_REF_VAR}=${FAKE_PROJECT_REF}\n`,
    );

    const result = runProductionPrismaCommand({
      command: "deploy",
      repoRoot: "/fake/repo",
      envFilePath: "/fake/repo/.env.production.local",
      inheritedEnv,
      fileExists,
      readFile,
      spawn,
    });

    expect(result.ok).toBe(false);
    expect(result.exitCode).toBe(1);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("target-verification gate: never spawns Prisma when DIRECT_URL has no explicit database path, even though its project reference otherwise matches exactly", () => {
    const directNoPath = `postgres://postgres.${FAKE_PROJECT_REF}:fake-pw@aws-0-us-east-1.pooler.supabase.com:5432`;
    const { fileExists, readFile, spawn, inheritedEnv } = baseDeps(
      `DATABASE_URL=${FAKE_POOLED_DATABASE_URL}\nDIRECT_URL=${directNoPath}\n${PRODUCTION_PROJECT_REF_VAR}=${FAKE_PROJECT_REF}\n`,
    );

    const result = runProductionPrismaCommand({
      command: "deploy",
      repoRoot: "/fake/repo",
      envFilePath: "/fake/repo/.env.production.local",
      inheritedEnv,
      fileExists,
      readFile,
      spawn,
    });

    expect(result.ok).toBe(false);
    expect(result.exitCode).toBe(1);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("target-verification gate: never spawns Prisma when BOTH URLs have no explicit database path, even though their project references match each other and the expected reference", () => {
    const { fileExists, readFile, spawn, inheritedEnv } = baseDeps(
      `DATABASE_URL=postgres://postgres.${FAKE_PROJECT_REF}:fake-pw@aws-0-us-east-1.pooler.supabase.com:6543\n` +
        `DIRECT_URL=postgres://postgres.${FAKE_PROJECT_REF}:fake-pw@aws-0-us-east-1.pooler.supabase.com:5432\n` +
        `${PRODUCTION_PROJECT_REF_VAR}=${FAKE_PROJECT_REF}\n`,
    );

    const result = runProductionPrismaCommand({
      command: "deploy",
      repoRoot: "/fake/repo",
      envFilePath: "/fake/repo/.env.production.local",
      inheritedEnv,
      fileExists,
      readFile,
      spawn,
    });

    // Two empty-path URLs must never be treated as "the same database" —
    // the real paths default this differently (see extractDatabaseName's
    // own doc comment), so this must refuse, not pass by coincidence.
    expect(result.ok).toBe(false);
    expect(result.exitCode).toBe(1);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("target-verification gate: never spawns Prisma for the demonstrated encoded-path false match, even though the expected reference is otherwise satisfied", () => {
    const { fileExists, readFile, spawn, inheritedEnv } = baseDeps(
      `DATABASE_URL=postgres://postgres.${FAKE_PROJECT_REF}:fake-pw@aws-0-us-east-1.pooler.supabase.com:5432/my/db\n` +
        `DIRECT_URL=postgres://postgres.${FAKE_PROJECT_REF}:fake-pw@aws-0-us-east-1.pooler.supabase.com:6543/my%2Fdb\n` +
        `${PRODUCTION_PROJECT_REF_VAR}=${FAKE_PROJECT_REF}\n`,
    );

    const result = runProductionPrismaCommand({
      command: "deploy",
      repoRoot: "/fake/repo",
      envFilePath: "/fake/repo/.env.production.local",
      inheritedEnv,
      fileExists,
      readFile,
      spawn,
    });

    expect(result.ok).toBe(false);
    expect(result.exitCode).toBe(1);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("target-verification gate: never spawns Prisma when the expected-reference variable is absent, even though DATABASE_URL/DIRECT_URL are both present and well-formed", () => {
    const { fileExists, readFile, spawn, inheritedEnv } = baseDeps(
      `DATABASE_URL=${FAKE_POOLED_DATABASE_URL}\nDIRECT_URL=${FAKE_POOLED_DIRECT_URL}\n`,
    );

    const result = runProductionPrismaCommand({
      command: "deploy",
      repoRoot: "/fake/repo",
      envFilePath: "/fake/repo/.env.production.local",
      inheritedEnv,
      fileExists,
      readFile,
      spawn,
    });

    expect(result.ok).toBe(false);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("target-verification gate: the production file's own reference value wins over a stale inherited one, exactly like DATABASE_URL/DIRECT_URL already do", () => {
    const { fileExists, readFile, spawn, inheritedEnv } = baseDeps(
      `DATABASE_URL=${FAKE_POOLED_DATABASE_URL}\nDIRECT_URL=${FAKE_POOLED_DIRECT_URL}\n${PRODUCTION_PROJECT_REF_VAR}=${FAKE_PROJECT_REF}\n`,
      { [PRODUCTION_PROJECT_REF_VAR]: OTHER_FAKE_PROJECT_REF },
    );

    const result = runProductionPrismaCommand({
      command: "status",
      repoRoot: "/fake/repo",
      envFilePath: "/fake/repo/.env.production.local",
      inheritedEnv,
      fileExists,
      readFile,
      spawn,
    });

    // If the stale inherited reference had won, this would be a
    // mismatch (the file's URLs identify FAKE_PROJECT_REF) and spawn
    // would never be called — succeeding here IS the proof the file won.
    expect(result).toEqual({ ok: true, exitCode: 0 });
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it("target-verification gate: verifies the exact same env object handed to spawn() — not a separately re-read value", () => {
    const { fileExists, readFile, spawn, inheritedEnv } = baseDeps(
      `DATABASE_URL=${FAKE_POOLED_DATABASE_URL}\nDIRECT_URL=${FAKE_POOLED_DIRECT_URL}\n${PRODUCTION_PROJECT_REF_VAR}=${FAKE_PROJECT_REF}\n`,
    );

    runProductionPrismaCommand({
      command: "status",
      repoRoot: "/fake/repo",
      envFilePath: "/fake/repo/.env.production.local",
      inheritedEnv,
      fileExists,
      readFile,
      spawn,
    });

    // readFile is called exactly once (loadProductionEnv's own single
    // read) — verification never triggers a second file read or a
    // separately-resolved copy of the configuration.
    expect(readFile).toHaveBeenCalledTimes(1);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0][2].env.DIRECT_URL).toBe(FAKE_POOLED_DIRECT_URL);
  });

  it("B: never spawns Prisma when the production env file is missing", () => {
    const { fileExists, readFile, spawn, inheritedEnv } = baseDeps(null);

    const result = runProductionPrismaCommand({
      command: "status",
      repoRoot: "/fake/repo",
      envFilePath: "/fake/repo/.env.production.local",
      inheritedEnv,
      fileExists,
      readFile,
      spawn,
    });

    expect(result.ok).toBe(false);
    expect(result.exitCode).toBe(1);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("C/D: never spawns Prisma when a required variable is missing", () => {
    const { fileExists, readFile, spawn, inheritedEnv } = baseDeps(`DATABASE_URL=${SENTINEL_DATABASE_URL}\n`);

    const result = runProductionPrismaCommand({
      command: "deploy",
      repoRoot: "/fake/repo",
      envFilePath: "/fake/repo/.env.production.local",
      inheritedEnv,
      fileExists,
      readFile,
      spawn,
    });

    expect(result.ok).toBe(false);
    expect(result.error).toContain("DIRECT_URL");
    expect(spawn).not.toHaveBeenCalled();
  });

  it("E: an unsupported command is rejected before ever checking the env file or spawning anything", () => {
    const { fileExists, readFile, spawn, inheritedEnv } = baseDeps(
      `DATABASE_URL=${SENTINEL_DATABASE_URL}\nDIRECT_URL=${SENTINEL_DIRECT_URL}\n`,
    );

    const result = runProductionPrismaCommand({
      command: "reset",
      repoRoot: "/fake/repo",
      envFilePath: "/fake/repo/.env.production.local",
      inheritedEnv,
      fileExists,
      readFile,
      spawn,
    });

    expect(result.ok).toBe(false);
    expect(result.error).toContain("Unsupported command");
    expect(fileExists).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
  });

  it("propagates the child process's real exit code on failure, never masking it as a generic 1", () => {
    const { fileExists, readFile, inheritedEnv } = baseDeps(
      `DATABASE_URL=${FAKE_POOLED_DATABASE_URL}\nDIRECT_URL=${FAKE_POOLED_DIRECT_URL}\n${PRODUCTION_PROJECT_REF_VAR}=${FAKE_PROJECT_REF}\n`,
    );
    const failingSpawn = vi.fn(() => {
      const err = Object.assign(new Error("Command failed"), { status: 7 });
      throw err;
    });

    const result = runProductionPrismaCommand({
      command: "status",
      repoRoot: "/fake/repo",
      envFilePath: "/fake/repo/.env.production.local",
      inheritedEnv,
      fileExists,
      readFile,
      spawn: failingSpawn,
    });

    expect(result.ok).toBe(false);
    expect(result.exitCode).toBe(7);
  });

  it("F: no returned error ever contains a sentinel or stale credential value, across every failure path", () => {
    const cases: Array<Record<string, unknown>> = [
      { command: "status", ...baseDeps(null, { DATABASE_URL: STALE_DATABASE_URL, DIRECT_URL: STALE_DIRECT_URL }) },
      { command: "status", ...baseDeps(`DATABASE_URL=${SENTINEL_DATABASE_URL}\n`) },
      { command: "not-a-real-command", ...baseDeps(`DATABASE_URL=${SENTINEL_DATABASE_URL}\nDIRECT_URL=${SENTINEL_DIRECT_URL}\n`) },
    ];

    for (const testCase of cases) {
      const result = runProductionPrismaCommand({
        repoRoot: "/fake/repo",
        envFilePath: "/fake/repo/.env.production.local",
        ...testCase,
      } as Parameters<typeof runProductionPrismaCommand>[0]);

      expect(result.ok).toBe(false);
      const message = String(result.error);
      expect(message).not.toContain(SENTINEL_DATABASE_URL);
      expect(message).not.toContain(SENTINEL_DIRECT_URL);
      expect(message).not.toContain(STALE_DATABASE_URL);
      expect(message).not.toContain(STALE_DIRECT_URL);
    }
  });
});
