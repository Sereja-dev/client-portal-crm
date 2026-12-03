#!/usr/bin/env node
// Pre-Launch Audit F2 (Prisma CLI env-loading ambiguity), extended by
// Database Environment Safety Phase 2 — the one safe, explicit path for
// running Prisma migration commands against Production.
//
// Two separate problems this closes:
//
// 1. `prisma.config.ts` imports bare "dotenv/config", which only ever
//    auto-loads a plain `.env` file — never any of the files below. A
//    plain `npx prisma migrate status`/`deploy` therefore silently reads
//    whatever stale DATABASE_URL/DIRECT_URL happens to be in `.env`/
//    `.env.local`/the inherited shell environment instead — what caused
//    real operator confusion during the Production database
//    password-rotation incident this hardening originally followed.
//
// 2. Phase 2: `.env.production.local` (this script's original choice)
//    turned out to be unsafe for a second, independent reason — it's one
//    of Next.js's own reserved env-file names, auto-loaded during any
//    LOCAL "production mode" run (`npm run build`, `next build`,
//    `next start`). Keeping real Production credentials there meant an
//    ordinary local build silently received them too, defeating the
//    isolation this script exists to guarantee. Production credentials
//    now live in `.env.production.db.local` instead — a filename that
//    does not match any of Next.js's exact reserved patterns
//    (`.env`, `.env.local`, `.env.$(NODE_ENV)`, `.env.$(NODE_ENV).local`),
//    so Next.js never auto-loads it under any NODE_ENV.
//
// This script is the fix for both: it refuses to run at all unless
// `.env.production.db.local` genuinely exists and defines both required
// variables, and it always spawns the repository-local Prisma CLI with an
// explicitly constructed environment where the production file's values
// win over anything already set (never `.env`, never `.env.local`, never
// the old `.env.production.local`, never an inherited shell value) — so a
// stale or accidentally-set value can never silently take over.
//
// Deliberately narrow: only "status" and "deploy" are accepted (mapped to
// `prisma migrate status`/`prisma migrate deploy`) — this is not a
// generic arbitrary-Prisma-command passthrough.

import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import dotenv from "dotenv";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));

export const REPO_ROOT = join(SCRIPT_DIR, "..");
// Deliberately NOT `.env.production.local` — see this file's own header
// comment, part 2. `.env.production.db.local` matches none of Next.js's
// reserved env-file patterns, so it is never auto-loaded by
// `npm run dev`/`npm run build`/`next start` — only by this script.
export const PRODUCTION_ENV_FILENAME = ".env.production.db.local";
export const REQUIRED_VARS = ["DATABASE_URL", "DIRECT_URL"];

// Target-verification hardening (Database Environment Safety Phase 3) —
// prisma.config.ts's own datasource.url is DIRECT_URL only (CLI
// operations never read DATABASE_URL at all), while src/lib/prisma.ts's
// application runtime client reads DATABASE_URL. Neither this file nor
// prisma.config.ts previously checked that the two actually name the
// same Supabase project — only that both are non-empty. A Supabase
// project reference is not a secret (it's the same string already
// public in NEXT_PUBLIC_SUPABASE_URL), so the operator supplies it here,
// alongside the two URLs it's checked against, rather than this file
// embedding a guessed or hardcoded value.
export const PRODUCTION_PROJECT_REF_VAR = "PRODUCTION_SUPABASE_PROJECT_REF";

// A real Supabase shared-pooler hostname looks like
// "aws-0-us-east-1.pooler.supabase.com" — confirmed against Supabase's
// own docs (Connect to your database; Supavisor FAQ). This one host
// serves many unrelated projects in the same region; project identity
// for a pooled connection lives in the username
// ("postgres.<project-ref>", or "<role>.<project-ref>" for a custom
// role), never the host.
const POOLER_HOSTNAME_RE = /\.pooler\.supabase\.com$/i;
// A true direct connection: "db.<project-ref>.supabase.co" — here the
// ref IS the hostname's own first label.
const DIRECT_HOSTNAME_RE = /^db\.([a-z0-9]+)\.supabase\.co$/i;
// Supabase project references are lowercase alphanumeric. Anything else
// extracted from a username or hostname is treated as unrecognized
// rather than accepted — this check exists to refuse ambiguity, not to
// normalize it.
const VALID_REF_RE = /^[a-z0-9]+$/i;
// A single, unencoded, plain-identifier path segment — the ordinary
// documented Supabase database-name format (the dashboard's own default
// is literally "postgres"; custom names are ordinary Postgres
// identifiers). Deliberately narrow, not merely "safe": `%` (any
// percent-encoding, valid or malformed) and `/` (a second path segment)
// are excluded outright rather than decoded or normalized, even in cases
// already confirmed to behave identically on both real paths (e.g. a
// multi-segment path) — a smaller, exactly-documented supported surface
// is preferred here over accumulating case-by-case exceptions.
const VALID_DB_NAME_RE = /^[A-Za-z0-9_-]+$/;

/** The only two operations this helper will ever run — never a passthrough. */
export const SUPPORTED_COMMANDS = {
  status: ["migrate", "status"],
  deploy: ["migrate", "deploy"],
};

/**
 * Loads the production env file (already resolved to `envFilePath`) via
 * dotenv's own `parse()` — never `dotenv.config()`, so nothing here ever
 * touches `process.env` directly — merges it on top of `inheritedEnv`
 * (production-file values always win: this is the explicit override this
 * helper exists to guarantee), and validates every one of `requiredVars`
 * is present in the result.
 *
 * Returns a fresh merged object for the caller to pass directly as a
 * child process's own `env`; never mutates `inheritedEnv`. `fileExists`/
 * `readFile` are injectable so tests can point this at a synthetic
 * fixture instead of a real credential file.
 *
 * Never includes a variable's value in any returned error message — only
 * the file path and, on a missing-variable failure, the variable's name.
 */
export function loadProductionEnv({
  envFilePath,
  inheritedEnv,
  requiredVars = REQUIRED_VARS,
  fileExists = existsSync,
  readFile = (path) => readFileSync(path, "utf8"),
}) {
  if (!fileExists(envFilePath)) {
    return {
      ok: false,
      error:
        `Production env file not found: ${envFilePath}\n` +
        `Refusing to fall back to any other .env file for a Production Prisma command.`,
    };
  }

  const parsed = dotenv.parse(readFile(envFilePath));
  const mergedEnv = { ...inheritedEnv, ...parsed };

  const missing = requiredVars.filter((key) => !mergedEnv[key]);
  if (missing.length > 0) {
    return {
      ok: false,
      error:
        `Missing required variable(s) in ${envFilePath}: ${missing.join(", ")}\n` +
        `Refusing to run any Prisma command against Production with an incomplete configuration.`,
    };
  }

  return { ok: true, env: mergedEnv };
}

/**
 * Returns the single value of a query parameter the real drivers treat as
 * an override, refusing (never picking one) if it appears more than once
 * — confirmed empirically that `URLSearchParams.get()`'s own first-wins
 * default does NOT match either real parser: `pg-connection-string` (the
 * application runtime's own driver) and this installed Prisma version's
 * migration engine (confirmed directly via `prisma migrate status`
 * against synthetic, unreachable hosts) both take the LAST occurrence.
 * Rather than duplicate that precedence and risk it being version- or
 * path-specific, any duplicate at all is treated as ambiguous.
 */
function singleQueryParamOrAmbiguous(url, name) {
  const values = url.searchParams.getAll(name);
  if (values.length > 1) {
    return { ok: false, error: `duplicate` };
  }
  return { ok: true, value: values[0] || "" };
}

/**
 * The database name a connection string identifies — always the URL's
 * own path segment for both real paths this app uses, confirmed
 * empirically, not assumed: neither `?dbname=` nor `?database=` changes
 * what `pg.Client` actually connects to (it reads only
 * `connectionParameters.database`, itself only ever set from the parsed
 * path — `node_modules/pg/lib/client.js:56`, `connection-parameters.js:64`
 * — `dbname` as a query key is a different, unrelated field `pg.Client`
 * never reads at all), and the installed migration engine's own reported
 * datasource name was likewise unaffected by a `?dbname=` override in a
 * synthetic test against an unreachable host.
 *
 * Only a single, unencoded, plain-identifier segment is accepted — see
 * `VALID_DB_NAME_RE`'s own comment. Everything else is refused, for two
 * independently confirmed reasons, not merely out of caution:
 *
 * 1. An EMPTY path (no path at all, or just `/`). Constructing `pg`'s own
 *    `ConnectionParameters` directly from a pathless URL shows it
 *    defaults the effective database to the CONNECTING USERNAME (tested
 *    with two different usernames, each reflected exactly), while this
 *    installed Prisma version's migration engine's own reported
 *    datasource name defaulted to a fixed `"postgres"` regardless of
 *    username (same two-username test) — two different real defaults,
 *    so neither can be assumed.
 * 2. A percent-encoded or multi-segment path. `decodeURIComponent`-ing
 *    the raw path (an earlier version of this function did this) was
 *    directly demonstrated to produce a false match: a `DIRECT_URL` path
 *    of `/my%2Fdb` and a `DATABASE_URL` path of `/my/db` both decode to
 *    `"my/db"` and would compare equal, yet neither `pg`
 *    (`ConnectionParameters.database`) nor the installed migration
 *    engine ever decodes the path at all — their real, undecoded values
 *    (`"my%2Fdb"` vs. `"my/db"`) are two different strings. Multi-segment
 *    paths with no encoding were separately confirmed to behave
 *    identically on both real paths (`pg` and the migration engine both
 *    keep the whole string, slashes included, verbatim) — but rather
 *    than carry that one narrow exception indefinitely, this accepts
 *    only the single-segment, unencoded shape Supabase's own documented
 *    connection strings actually use, and refuses everything else as
 *    unsupported.
 *
 * No decoding of any kind happens here — the raw path segment is
 * compared exactly as both real drivers would see it, never normalized.
 */
function extractDatabaseName(url) {
  const raw = url.pathname.replace(/^\//, "");
  if (raw === "") {
    return { ok: false, error: "connection URL has no explicit database name in its path" };
  }
  if (!VALID_DB_NAME_RE.test(raw)) {
    return {
      ok: false,
      error:
        "connection URL's database-name path segment is not a single, unencoded, plain-identifier name — " +
        "refusing rather than guessing its effective value",
    };
  }
  return { ok: true, value: raw };
}

/**
 * Extracts the Supabase project reference a connection string identifies
 * — never the connection string itself, never the password, never the
 * full username. Returns `{ ok: false, error }` (never a guess) for
 * anything that doesn't cleanly match one of the two shapes this
 * repository's own documentation describes (direct, or shared-pooler —
 * see this file's own header comment above `POOLER_HOSTNAME_RE`):
 *
 * - missing or unparsable as a URL,
 * - a pooler hostname whose username isn't exactly `<role>.<ref>` (zero
 *   or more than one `.` separator, or either side empty) — this is
 *   deliberately strict: a role name that happens to contain a literal
 *   `.` would also be rejected here rather than guessed at,
 *
 * - a pooler username that fails `decodeURIComponent` (a malformed
 *   percent-escape) rather than being used raw,
 * - any hostname matching neither the direct nor the pooler shape,
 * - an extracted ref containing anything outside `[a-z0-9]`,
 * - a `?host=` query parameter specified more than once, or naming more
 *   than one host (Postgres's own comma-separated multi-host syntax) —
 *   which one would actually be used is ambiguous, so this refuses
 *   rather than picking one,
 * - a `?user=` query parameter present at all on a pooler-shaped URL —
 *   see the dedicated note below this list for why that one is refused
 *   outright rather than resolved,
 * - no explicit database name at all (no path, or just `/`), or a
 *   database-name path that isn't a single, unencoded, plain-identifier
 *   segment (a percent-encoded or multi-segment path, for example) —
 *   see extractDatabaseName()'s own doc comment for the confirmed,
 *   demonstrated reasons for each.
 *
 * Port is deliberately not part of this decision: Session mode (5432)
 * and Transaction mode (6543) pooled connections share the identical
 * hostname/username convention — only the hostname shape distinguishes
 * "pooled" from "direct" at all.
 *
 * The `?host=` query parameter, when present and non-empty, is what this
 * repo's actual Postgres driver uses — confirmed directly against the
 * installed `pg-connection-string` (what `pg`/`@prisma/adapter-pg` parses
 * every connection string with) and `pg`'s own `Client` (`this.host =
 * this.connectionParameters.host`, `node_modules/pg/lib/client.js`): it
 * overrides the URL's own authority-section hostname entirely, not merely
 * supplements it. **Also confirmed directly against this installed
 * Prisma version's own migration engine** (`npx prisma migrate status`
 * against a synthetic, unreachable authority host with a `?host=`
 * override to a different synthetic host — the engine's connection error
 * named the override host, not the authority one): the two paths agree
 * on this, so `DIRECT_URL` and `DATABASE_URL` are checked identically
 * here. A connection string whose authority hostname looks like a
 * legitimate Supabase host but carries a `?host=` pointing elsewhere
 * would otherwise pass this check while the real connection went
 * somewhere else — so that query parameter, not `url.hostname`, is what
 * gets matched against the known shapes whenever it's present.
 * `hostaddr` is not handled the same way: confirmed by the same source
 * reading that the plain (non-native) `pg` driver this app uses never
 * reads a user-supplied `hostaddr` from the parsed connection string at
 * all — only `getLibpqConnectionString()`, used solely by the optional
 * `pg-native` binding this app does not use, ever constructs one, and it
 * always derives it itself via a fresh DNS lookup of `host`, never from
 * anything in the original URL. A stray `PGHOST` (or other standard
 * libpq) environment variable in the operator's own shell was also
 * confirmed, empirically, NOT to override an explicit URL for either
 * path — both always prefer the URL's own value once one is given.
 *
 * `?user=` is handled differently from `?host=`: it is refused outright
 * whenever present on a pooler-shaped URL, never resolved to an
 * "effective" value. This is not caution over an unconfirmed case — it is
 * the result of a confirmed, genuine divergence between the two real
 * paths. Tested directly against a local (non-production) Postgres with
 * a `?user=` override naming a nonexistent role: the application
 * runtime's own driver (`pg`) honored the override and failed
 * authenticating as that role, while this installed Prisma version's
 * migration engine ignored the override entirely and succeeded
 * connecting as the authority username instead. Because this one
 * function is shared by both `DIRECT_URL` and `DATABASE_URL` and cannot
 * know which real path will consume its result, resolving `?user=` to
 * either precedence would be correct for one path and silently wrong for
 * the other — specifically, an override that happens to match the
 * expected project could mask a genuinely different authority username
 * the migration engine would actually use. Refusing outright is the only
 * choice consistent with a narrow, fail-closed policy once that
 * divergence is confirmed rather than merely unverified.
 */
export function parseSupabaseProjectRef(connectionUrl) {
  if (!connectionUrl) {
    return { ok: false, error: "missing connection URL" };
  }

  let url;
  try {
    url = new URL(connectionUrl);
  } catch {
    return { ok: false, error: "connection URL is not a valid URL" };
  }

  const hostParam = singleQueryParamOrAmbiguous(url, "host");
  if (!hostParam.ok) {
    return { ok: false, error: "connection URL's `host` query parameter is specified more than once" };
  }
  const hostOverride = hostParam.value;
  if (hostOverride && hostOverride.includes(",")) {
    return { ok: false, error: "connection URL's `host` query parameter names more than one host" };
  }
  const effectiveHostname = hostOverride || url.hostname;

  const dbNameResult = extractDatabaseName(url);
  if (!dbNameResult.ok) {
    return { ok: false, error: dbNameResult.error };
  }
  const dbName = dbNameResult.value;

  const directMatch = DIRECT_HOSTNAME_RE.exec(effectiveHostname);
  if (directMatch) {
    const ref = directMatch[1];
    return VALID_REF_RE.test(ref)
      ? { ok: true, ref: ref.toLowerCase(), shape: "direct", dbName }
      : { ok: false, error: "direct-connection hostname's reference segment is not a recognized shape" };
  }

  if (POOLER_HOSTNAME_RE.test(effectiveHostname)) {
    // `?user=` is refused outright whenever present — never resolved to
    // an "effective" value, unlike `?host=` above. Confirmed empirically,
    // directly, that the two real paths genuinely DISAGREE on this one:
    // against a local (non-production) Postgres, `pg` (DATABASE_URL's own
    // driver) honored a `?user=` override and failed using that override
    // username, while this installed Prisma version's migration engine
    // (DIRECT_URL) ignored the override entirely and succeeded using the
    // authority username instead. Since this one function is shared by
    // both URLs and cannot know which real path will consume its result,
    // picking either precedence would be correct for one path and silently
    // wrong for the other — specifically, a `?user=` value that happens to
    // match the expected project could mask a wrong authority username
    // the migration engine would actually use. Per a narrow, fail-closed
    // policy, this refuses rather than guessing which precedence applies.
    if (url.searchParams.has("user")) {
      return { ok: false, error: "pooler connection URL carries a `user` query parameter, which this check cannot safely resolve" };
    }
    const rawUsername = url.username;
    let decodedUsername;
    try {
      decodedUsername = decodeURIComponent(rawUsername);
    } catch {
      return { ok: false, error: "pooler connection username is not validly encoded" };
    }
    const parts = decodedUsername.split(".");
    if (parts.length !== 2 || parts[0] === "" || parts[1] === "") {
      return {
        ok: false,
        error: "pooler connection username is not the expected `<role>.<project-ref>` shape — refusing rather than guessing",
      };
    }
    const ref = parts[1];
    return VALID_REF_RE.test(ref)
      ? { ok: true, ref: ref.toLowerCase(), shape: "pooler", dbName }
      : { ok: false, error: "pooler connection username's reference segment is not a recognized shape" };
  }

  return { ok: false, error: "connection hostname is not a recognized Supabase direct or pooler shape" };
}

/**
 * Verifies that DATABASE_URL (the application runtime client's own
 * target — src/lib/prisma.ts) and DIRECT_URL (what prisma.config.ts
 * actually hands every Prisma CLI operation, including migrate
 * status/deploy — DATABASE_URL is never read for those) both identify
 * the SAME Supabase project as `env[PRODUCTION_PROJECT_REF_VAR]`, an
 * operator-supplied, non-secret value — never a value this file invents
 * or hardcodes.
 *
 * Takes the exact same merged `env` object loadProductionEnv() already
 * produced and runProductionPrismaCommand() is about to hand the real
 * Prisma subprocess — never a separately-read or separately-resolved
 * value — so there is no window between "verified" and "spawned" in
 * which the target could have changed unnoticed; see
 * runProductionPrismaCommand()'s own call site below.
 *
 * Also compares the two URLs' own database names (their path segment —
 * confirmed, not assumed, to be what both real paths actually use; see
 * extractDatabaseName()'s own doc comment) against each other. Matching
 * project references establish only that migrations and the running
 * application would reach the same Supabase *project* — a project can
 * still hold more than one database, so this is a separate, necessary
 * check, not a redundant one. There is deliberately no operator-supplied
 * "expected database name" to compare against, the way there is for the
 * project reference: the two URLs agreeing with each other is the whole
 * requirement here; nothing claims to independently know which database
 * name is "correct" beyond that.
 *
 * Fails closed on every ambiguous or mismatched case: missing the
 * expected-ref variable, either URL unparsable, either URL's reference
 * unrecognized, either URL's reference not equal to the expected one, the
 * two URLs' own references not equal to EACH OTHER (a split-brain case
 * distinct from either simply being wrong), or the two URLs' own database
 * names not equal to each other, are all refusals, never a pass. Every
 * message below names only non-secret reference/database-name strings
 * (the same category of value as NEXT_PUBLIC_SUPABASE_URL) — never a
 * full URL, username, password, or token.
 */
export function verifyProjectReferences({ env }) {
  const expectedRef = env[PRODUCTION_PROJECT_REF_VAR];
  if (!expectedRef) {
    return {
      ok: false,
      error:
        `${PRODUCTION_PROJECT_REF_VAR} is not set in the production env file.\n` +
        `Refusing to run any Prisma command against Production without an operator-confirmed project reference to verify against.`,
    };
  }
  if (!VALID_REF_RE.test(expectedRef)) {
    return { ok: false, error: `${PRODUCTION_PROJECT_REF_VAR} is not a recognized project-reference shape.` };
  }
  const normalizedExpected = expectedRef.toLowerCase();

  const directResult = parseSupabaseProjectRef(env.DIRECT_URL);
  if (!directResult.ok) {
    return { ok: false, error: `DIRECT_URL: ${directResult.error}` };
  }
  const databaseResult = parseSupabaseProjectRef(env.DATABASE_URL);
  if (!databaseResult.ok) {
    return { ok: false, error: `DATABASE_URL: ${databaseResult.error}` };
  }

  if (directResult.ref !== databaseResult.ref) {
    return {
      ok: false,
      error:
        `DIRECT_URL identifies project "${directResult.ref}" but DATABASE_URL identifies a different project ` +
        `"${databaseResult.ref}" — migrations and the application runtime client would target different ` +
        `Supabase projects. Refusing.`,
    };
  }
  if (directResult.ref !== normalizedExpected) {
    return {
      ok: false,
      error:
        `DIRECT_URL/DATABASE_URL identify project "${directResult.ref}", but ${PRODUCTION_PROJECT_REF_VAR} is ` +
        `"${normalizedExpected}" — this does not match the project you confirmed in the Supabase dashboard. Refusing.`,
    };
  }

  // The same project can still hold more than one database — matching
  // project references alone does not establish that migrations and the
  // running application operate on the same one. Database names are not
  // secrets (typically "postgres" by default), so this is safe to name
  // directly in the error.
  if (directResult.dbName !== databaseResult.dbName) {
    return {
      ok: false,
      error:
        `DIRECT_URL and DATABASE_URL identify the same project but different database names ` +
        `("${directResult.dbName}" vs. "${databaseResult.dbName}") — migrations would apply to a different ` +
        `database than the one the running application queries. Refusing.`,
    };
  }

  return { ok: true };
}

/** Maps the narrow, supported command name to its exact `prisma` argv — never a passthrough of arbitrary arguments. */
export function resolvePrismaArgs(command) {
  const args = SUPPORTED_COMMANDS[command];
  if (!args) {
    const supported = Object.keys(SUPPORTED_COMMANDS).join(", ");
    return {
      ok: false,
      error: `Unsupported command "${command ?? ""}". Supported commands: ${supported}.`,
    };
  }
  return { ok: true, args };
}

/**
 * Orchestrates one Production Prisma CLI invocation end to end. Every
 * I/O-touching dependency (filesystem, the actual child-process spawn) is
 * injectable, so this entire flow — including the decision of *whether*
 * to spawn Prisma at all — is testable without a real .env.production.local,
 * a real database, or a real child process.
 */
export function runProductionPrismaCommand({
  command,
  repoRoot = REPO_ROOT,
  envFilePath = join(repoRoot, PRODUCTION_ENV_FILENAME),
  inheritedEnv = process.env,
  fileExists = existsSync,
  readFile = (path) => readFileSync(path, "utf8"),
  spawn = (bin, args, options) => execFileSync(bin, args, options),
  prismaCliPath = join(repoRoot, "node_modules/prisma/build/index.js"),
  execPath = process.execPath,
}) {
  const argsResult = resolvePrismaArgs(command);
  if (!argsResult.ok) {
    return { ok: false, error: argsResult.error, exitCode: 1 };
  }

  const envResult = loadProductionEnv({ envFilePath, inheritedEnv, fileExists, readFile });
  if (!envResult.ok) {
    return { ok: false, error: envResult.error, exitCode: 1 };
  }

  // Verified against the exact same envResult.env object spawn() is
  // about to receive below — not a separate read, not a separate
  // moment in time. Applies to BOTH "status" and "deploy": status also
  // connects to a real remote database, and gating only the mutating
  // command would leave an easy, ungated way to inspect the wrong
  // target. Anything other than ok:true here — a failure, or this
  // check never having run — must never reach spawn().
  const verifyResult = verifyProjectReferences({ env: envResult.env });
  if (!verifyResult.ok) {
    return { ok: false, error: verifyResult.error, exitCode: 1 };
  }

  try {
    spawn(execPath, [prismaCliPath, ...argsResult.args], {
      cwd: repoRoot,
      env: envResult.env,
      stdio: "inherit",
    });
    return { ok: true, exitCode: 0 };
  } catch (err) {
    // execFileSync throws on a non-zero child exit (or spawn failure) —
    // only the numeric exit status is ever read off the error here, never
    // the error object itself (which Node populates with the argv, not
    // any secret, but there is no reason to print it regardless).
    const exitCode = typeof err?.status === "number" ? err.status : 1;
    return { ok: false, error: "Prisma command exited with a non-zero status.", exitCode };
  }
}

const isMainModule = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMainModule) {
  const result = runProductionPrismaCommand({ command: process.argv[2] });
  if (!result.ok && result.error) {
    console.error(`[prisma-production] ${result.error}`);
  }
  process.exit(result.exitCode);
}
