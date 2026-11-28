/**
 * Prevents `npm run db:seed` from writing to an unintended Supabase
 * project — most importantly, Production — by default.
 *
 * TRUST MODEL — read this before changing anything below.
 *
 * This guard proves exactly one thing: that NEXT_PUBLIC_SUPABASE_URL (the
 * Auth/Storage target), DATABASE_URL (the Postgres write target), and
 * SEED_ALLOWED_SUPABASE_PROJECT_REF (an explicit, separately-typed
 * confirmation) all name the *same* Supabase project. An earlier version
 * of this guard checked only NEXT_PUBLIC_SUPABASE_URL and did not notice
 * when DATABASE_URL pointed somewhere else entirely — seeding would have
 * run against whatever DATABASE_URL named, Production included, as long
 * as the one checked variable happened to look right. This version closes
 * that specific gap: all three must independently agree.
 *
 * It CANNOT prove the agreed-upon project is not Production. If an
 * operator points NEXT_PUBLIC_SUPABASE_URL, DATABASE_URL, and
 * SEED_ALLOWED_SUPABASE_PROJECT_REF at the real Production project — by
 * mistake or on purpose — every check here passes, because internal
 * consistency is all three values can ever establish from inside this
 * process. Nothing in this script can learn which project ref Production
 * actually uses without being told, and this script is deliberately never
 * told that (doing so would mean embedding or fetching a real Production
 * identifier here, which this change does not do).
 *
 * Two things follow from that limitation, both deliberate:
 *
 * 1. The error messages below never suggest a value to type in. An
 *    earlier version printed "set it to <whatever's currently
 *    configured>" — convenient when the operator's setup is already
 *    correct, but exactly backwards when NEXT_PUBLIC_SUPABASE_URL happens
 *    to be pointed at Production: it would have suggested confirming
 *    that. Every message here just explains what didn't match and points
 *    at the docs, never the live value as "the answer."
 *
 * 2. SEED_BLOCKED_SUPABASE_PROJECT_REFS exists as a second, independent
 *    layer for whoever actually knows Production's project ref (the
 *    owner, not this script) to use: any ref listed there is refused
 *    outright, and this check is never skipped by
 *    SEED_ALLOWED_SUPABASE_PROJECT_REF agreeing with it. It is empty by
 *    default and provides no protection until the owner deliberately
 *    populates it — that is an unavoidable, separate setup step, not
 *    something this guard can do on its own.
 */

/** Supabase project refs are always exactly 20 lowercase alphanumeric characters. */
const PROJECT_REF_PATTERN = /^[a-z0-9]{20}$/;

function normalizeRef(ref: string): string {
  return ref.trim().toLowerCase();
}

function isValidRef(ref: string): boolean {
  return PROJECT_REF_PATTERN.test(ref);
}

/**
 * The Auth/Storage target: NEXT_PUBLIC_SUPABASE_URL, e.g.
 * "https://abcdefghijklmnopqrst.supabase.co". Only this exact, documented
 * hosted-API format is recognized; anything else returns null rather than
 * guessing. `new URL()` (not a whole-string regex) is used so a
 * percent-encoded or Unicode/IDN-confusable hostname is normalized by the
 * platform's own URL parser before comparison, instead of being matched
 * as a raw string.
 */
export function extractSupabaseProjectRefFromApiUrl(url: string | undefined): string | null {
  if (!url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;

  const match = parsed.hostname.match(/^([a-z0-9]{20})\.supabase\.co$/i);
  if (!match) return null;

  const ref = normalizeRef(match[1]);
  return isValidRef(ref) ? ref : null;
}

export type DatabaseUrlKind = "direct" | "pooler" | "unrecognized";

/**
 * The actual Postgres write target: DATABASE_URL. Recognizes exactly two
 * documented Supabase formats and nothing else:
 *   - direct:  postgresql://...@db.<ref>.supabase.co:5432/...
 *   - pooler:  postgresql://postgres.<ref>:...@aws-<n>-<region>.pooler.supabase.com:6543/...
 *             (the project ref lives in the username, not the hostname)
 * A local Postgres database, a custom domain, a proxy, or any other
 * unrecognized shape returns `{ ref: null, kind: "unrecognized" }` —
 * deliberately not guessed at. The username is decoded with
 * `decodeURIComponent` (URL's own `.username` getter returns it still
 * percent-encoded) so a percent-encoded username is compared correctly
 * rather than as raw encoded text; a username that fails to decode is
 * treated as unrecognized.
 */
export function extractSupabaseProjectRefFromDatabaseUrl(
  url: string | undefined,
): { ref: string | null; kind: DatabaseUrlKind } {
  if (!url) return { ref: null, kind: "unrecognized" };
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return { ref: null, kind: "unrecognized" };
  }
  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    return { ref: null, kind: "unrecognized" };
  }

  const directMatch = parsed.hostname.match(/^db\.([a-z0-9]{20})\.supabase\.co$/i);
  if (directMatch) {
    const ref = normalizeRef(directMatch[1]);
    return isValidRef(ref) ? { ref, kind: "direct" } : { ref: null, kind: "unrecognized" };
  }

  const isPoolerHost = /^aws-\d+-[a-z0-9-]+\.pooler\.supabase\.(?:com|co)$/i.test(parsed.hostname);
  if (isPoolerHost) {
    let username: string;
    try {
      username = decodeURIComponent(parsed.username ?? "");
    } catch {
      return { ref: null, kind: "unrecognized" };
    }
    const userMatch = username.match(/^postgres\.([a-z0-9]{20})$/i);
    if (userMatch) {
      const ref = normalizeRef(userMatch[1]);
      return isValidRef(ref) ? { ref, kind: "pooler" } : { ref: null, kind: "unrecognized" };
    }
  }

  return { ref: null, kind: "unrecognized" };
}

export class SeedTargetNotAllowedError extends Error {}

export interface SeedTargetConfig {
  /** NEXT_PUBLIC_SUPABASE_URL — the Auth/Storage write target. */
  supabaseApiUrl: string | undefined;
  /** DATABASE_URL — the actual Postgres write target. */
  databaseUrl: string | undefined;
  /** SEED_ALLOWED_SUPABASE_PROJECT_REF — an explicit, deliberately-typed confirmation. */
  allowedProjectRef: string | undefined;
  /**
   * SEED_BLOCKED_SUPABASE_PROJECT_REFS — optional, comma-separated. A ref
   * listed here is refused unconditionally, even if it matches
   * `allowedProjectRef` exactly. Empty by default; populating it with
   * Production's real ref is a deliberate step for whoever knows that
   * value, not something this guard infers.
   */
  blockedProjectRefs: string | undefined;
}

/**
 * Throws `SeedTargetNotAllowedError` unless the Auth target, the database
 * target, and an explicit allowlist all independently resolve to the
 * exact same Supabase project, and that project isn't on the (optional)
 * blocklist. Call this before any other seeding work happens — before
 * any Auth, Storage, or database call.
 */
export function assertSeedTargetIsAllowed(config: SeedTargetConfig): void {
  const authRef = extractSupabaseProjectRefFromApiUrl(config.supabaseApiUrl);
  if (!authRef) {
    throw new SeedTargetNotAllowedError(
      "Refusing to seed: NEXT_PUBLIC_SUPABASE_URL is missing or is not a recognized " +
        "https://<project-ref>.supabase.co URL. This guard only recognizes Supabase's " +
        "standard hosted API URL format and refuses to guess at anything else — see " +
        ".env.example and the README's Live demo section.",
    );
  }

  const { ref: dbRef, kind: dbKind } = extractSupabaseProjectRefFromDatabaseUrl(config.databaseUrl);
  if (!dbRef) {
    throw new SeedTargetNotAllowedError(
      "Refusing to seed: DATABASE_URL is missing or does not match a recognized Supabase " +
        "direct (db.<ref>.supabase.co) or pooler (aws-<n>-<region>.pooler.supabase.com with a " +
        "postgres.<ref> username) connection format. A local Postgres database, a custom " +
        "domain, or a proxy is not recognized by this guard and is refused rather than " +
        "guessed at — see .env.example and the README's Live demo section for the supported " +
        "local/test setup.",
    );
  }

  if (!config.allowedProjectRef || !isValidRef(normalizeRef(config.allowedProjectRef))) {
    throw new SeedTargetNotAllowedError(
      "Refusing to seed: SEED_ALLOWED_SUPABASE_PROJECT_REF is not set to a valid Supabase " +
        "project ref. Set it yourself, deliberately, after independently confirming which " +
        "project you intend to seed — see .env.example. (This message does not suggest a " +
        "value on purpose: copying whatever is currently configured would defeat the point " +
        "of this check if that configuration is itself wrong.)",
    );
  }
  const allowedRef = normalizeRef(config.allowedProjectRef);

  if (authRef !== dbRef) {
    throw new SeedTargetNotAllowedError(
      `Refusing to seed: the Auth/Storage project (from NEXT_PUBLIC_SUPABASE_URL) and the ` +
        `database project (from DATABASE_URL, a ${dbKind} connection) do not match. Seeding ` +
        "requires both to name the exact same Supabase project.",
    );
  }

  if (authRef !== allowedRef) {
    throw new SeedTargetNotAllowedError(
      "Refusing to seed: the configured project does not match " +
        "SEED_ALLOWED_SUPABASE_PROJECT_REF. Re-check NEXT_PUBLIC_SUPABASE_URL, DATABASE_URL, " +
        "and the allowlist value independently — do not assume one of them is correct because " +
        "another one is.",
    );
  }

  if (config.blockedProjectRefs) {
    const blocked = config.blockedProjectRefs
      .split(",")
      .map((ref) => normalizeRef(ref))
      .filter(Boolean);
    if (blocked.includes(allowedRef)) {
      throw new SeedTargetNotAllowedError(
        "Refusing to seed: this project is listed in SEED_BLOCKED_SUPABASE_PROJECT_REFS. This " +
          "blocklist is never overridden by SEED_ALLOWED_SUPABASE_PROJECT_REF agreeing with it.",
      );
    }
  }
}
