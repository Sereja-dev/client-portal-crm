import "server-only";
import { getVerifiedAuthUser } from "@/lib/supabase/server";
import { isPlatformAdmin } from "@/lib/platform-admin/authorization";
import { getPlatformDeploymentConfig } from "@/lib/legal/platform-config";

/**
 * Temporary, narrowly-scoped diagnostic for one question only: what
 * project reference does this specific running deployment's own
 * DATABASE_URL/DIRECT_URL CONFIGURATION resolve to, so it can be compared
 * against a value the operator independently confirmed in the Supabase
 * dashboard? Nothing else.
 *
 * IMPORTANT, stated precisely so it is never overclaimed: this parses
 * the configured connection string. It never opens a database
 * connection, never issues a query, and therefore never confirms the
 * database is actually reachable, that credentials are valid, or that a
 * connection would succeed — only what the configured string identifies.
 * Whether the target is actually live and connectable is a separate
 * question this diagnostic does not answer (see docs/operator-setup.md's
 * own "Target verification" section for why status/deploy's own real
 * connection attempt is the thing that answers that, under its own
 * separate authorization).
 *
 * Deliberately a SEPARATE, minimal parser from scripts/prisma-production.mjs's
 * own verifyProjectReferences() rather than importing it — that module is
 * a standalone operational script outside src/, written for a different
 * purpose (gating a destructive migration command before it runs). This
 * diagnostic is read-only introspection, never a safety gate before a
 * mutating action — but it still reuses that module's own fail-closed
 * policy for query-parameter overrides: scripts/prisma-production.mjs's
 * own review found that pg (DATABASE_URL's driver) and the Prisma
 * migration engine (DIRECT_URL's own CLI path) can disagree on which
 * host/user a `?host=`/`?user=` override actually resolves to. A
 * read-only parser has the identical ambiguity — reporting a ref based on
 * the authority hostname while a `?host=` override silently pointed the
 * real driver elsewhere would be a confidently wrong answer, worse than
 * refusing. Any query parameter at all makes this refuse rather than
 * guess which one.
 *
 * Disabled unless DB_TARGET_DIAGNOSTIC_ENABLED is exactly "true" (same
 * strict-string convention as GOOGLE_AUTH_ENABLED/isFreeBetaModeEnabled)
 * — absent by default even once deployed. Remove this file and its route
 * once the comparison it exists for has been made.
 */

const DIRECT_HOSTNAME_RE = /^db\.([a-z0-9]+)\.supabase\.co$/i;
const POOLER_HOSTNAME_RE = /\.pooler\.supabase\.com$/i;
const VALID_REF_RE = /^[a-z0-9]+$/i;
const VALID_DB_NAME_RE = /^[A-Za-z0-9_-]+$/;

export type ParsedConnectionConfig =
  | { ok: true; ref: string; dbName: string; shape: "direct" | "pooler" }
  | { ok: false; error: string };

/**
 * Pure, no I/O, no network — reused identifiers only (project ref,
 * database name), never the hostname, username, password, query
 * parameters, or any other segment of the original string. Fails closed
 * (ok: false) on anything ambiguous, exactly like the production
 * wrapper's own policy, rather than guessing.
 */
export function parseConnectionConfig(connectionString: string | undefined): ParsedConnectionConfig {
  if (!connectionString) {
    return { ok: false, error: "not set" };
  }
  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    return { ok: false, error: "not a valid URL" };
  }

  if ([...url.searchParams.keys()].length > 0) {
    return { ok: false, error: "connection string has query parameters this diagnostic does not resolve" };
  }

  const rawPath = url.pathname.replace(/^\//, "");
  if (!VALID_DB_NAME_RE.test(rawPath)) {
    return { ok: false, error: "database path is not a single recognized identifier" };
  }
  const dbName = rawPath;

  const directMatch = DIRECT_HOSTNAME_RE.exec(url.hostname);
  if (directMatch) {
    const ref = directMatch[1];
    if (!VALID_REF_RE.test(ref)) return { ok: false, error: "direct hostname's reference segment is not recognized" };
    return { ok: true, ref: ref.toLowerCase(), dbName, shape: "direct" };
  }

  if (POOLER_HOSTNAME_RE.test(url.hostname)) {
    const userParts = decodeURIComponent(url.username).split(".");
    if (userParts.length !== 2 || !VALID_REF_RE.test(userParts[1])) {
      return { ok: false, error: "pooler username is not the expected <role>.<ref> shape" };
    }
    return { ok: true, ref: userParts[1].toLowerCase(), dbName, shape: "pooler" };
  }

  return { ok: false, error: "hostname is not a recognized Supabase direct or pooler shape" };
}

export type DiagnosticResult =
  | {
      ok: true;
      data: {
        /** Parsed from configuration only — see this file's own header comment. Never a confirmed live connection. */
        directUrlConfig: ParsedConnectionConfig;
        /** Parsed from configuration only — see this file's own header comment. Never a confirmed live connection. */
        databaseUrlConfig: ParsedConnectionConfig;
        deployment: {
          environment: string | null;
          commitSha: string | null;
          commitShaShort: string | null;
          /**
           * Vercel's own unique per-build hostname (already used
           * elsewhere in this app — src/lib/legal/platform-config.ts's
           * own doc comment: "present on every real Vercel deployment
           * (preview or production)"). Included because commitSha alone
           * does not uniquely identify a deployment — the same commit
           * can be built more than once (a manual redeploy, a rollback
           * that re-triggers a build), each time with whatever
           * environment variables were configured at THAT build, which
           * could differ between two builds of the identical commit.
           * VERCEL_URL is assigned fresh per build and is not a secret.
           */
          deploymentUrl: string | null;
        };
      };
    }
  | { ok: false; status: 404 };

/**
 * The one function this route's GET handler calls — kept separate and
 * testable with plain Vitest, the same split this repo's own search
 * route (getSearchRequestContext) already establishes. Fails closed with
 * an identical 404 whether the feature flag is off, there's no session,
 * or the session isn't platform-admin — never a distinct 401/403 that
 * would confirm this route's existence to anyone not already authorized.
 */
export async function getDbTargetDiagnosticResult(): Promise<DiagnosticResult> {
  if (process.env.DB_TARGET_DIAGNOSTIC_ENABLED !== "true") {
    return { ok: false, status: 404 };
  }

  const user = await getVerifiedAuthUser();
  if (!user || !isPlatformAdmin(user.email)) {
    return { ok: false, status: 404 };
  }

  const deploymentConfig = getPlatformDeploymentConfig();

  return {
    ok: true,
    data: {
      directUrlConfig: parseConnectionConfig(process.env.DIRECT_URL),
      databaseUrlConfig: parseConnectionConfig(process.env.DATABASE_URL),
      deployment: {
        environment: deploymentConfig.environment,
        commitSha: deploymentConfig.commitSha,
        commitShaShort: deploymentConfig.commitShaShort,
        deploymentUrl: process.env.VERCEL_URL ?? null,
      },
    },
  };
}
