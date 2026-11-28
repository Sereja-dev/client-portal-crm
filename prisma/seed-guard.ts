/**
 * Prevents `npm run db:seed` from writing to an unintended Supabase
 * project — most importantly, Production — by default.
 *
 * TRUST MODEL — read this before changing anything below. There are two
 * genuinely different paths here, with two genuinely different strengths
 * of evidence. Conflating them is the mistake this file exists to avoid —
 * and overstating either one is exactly as much a mistake as understating
 * it.
 *
 * ── THE LOCAL PATH (rules out one specific mistake — not a guarantee) ──
 * If NEXT_PUBLIC_SUPABASE_URL *and* DATABASE_URL both resolve to a
 * loopback host (127.0.0.1, ::1, or "localhost" — see `isLoopbackHost`),
 * seeding is allowed unconditionally. This is the repository's own
 * documented local-development path: `supabase/config.toml` configures
 * the Supabase CLI's local stack at exactly these ports (API 54321, DB
 * 54322) — `supabase start` is what a developer runs to get both.
 *
 * Be precise about what "loopback" actually rules out: it means this
 * configuration is not a direct remote connection string — the single
 * most common way this guard's predecessor could have been pointed at
 * Production by accident (a copy-pasted or stale hosted URL). It does
 * NOT mean, and this file cannot verify, that nothing is listening on
 * that loopback port and silently forwarding every connection to a
 * remote host — an SSH tunnel, a port-forward, or a local proxy can bind
 * 127.0.0.1 and relay everything behind it to anywhere, including
 * Production, and from inside this process a tunneled loopback
 * connection is indistinguishable from a genuinely local one. There is
 * no reliable way to detect that from here, and this file does not
 * pretend to. If you are running such a tunnel or proxy, this check does
 * not protect you — never point one at Production and then "seed
 * locally" through it.
 *
 * ── THE REMOTE PATH (consistency only, never proof) ────────────────────
 * If both targets are hosted (a real *.supabase.co project), seeding
 * requires `SEED_ALLOW_REMOTE_TARGET=true` *and* an explicit
 * `SEED_ALLOWED_SUPABASE_PROJECT_REF` that matches both the Auth/Storage
 * project (NEXT_PUBLIC_SUPABASE_URL) and the database project
 * (DATABASE_URL) exactly. All this proves is that three independently-
 * configured values agree with each other. It does NOT prove the project
 * they agree on isn't Production — nothing inside this process can learn
 * what Production's real project ref is without being told, and this
 * file is deliberately never told that. `SEED_ALLOW_REMOTE_TARGET` exists
 * specifically so going remote at all requires a second, separate,
 * deliberate action beyond "the strings happen to match" — the local
 * path needs no such flag, on purpose, because it doesn't need the help.
 *
 * `SEED_BLOCKED_SUPABASE_PROJECT_REFS` is a further, independent veto for
 * the remote path only: a ref listed there is refused even if every other
 * check passes. It is empty by default and provides no protection until
 * the project owner — who actually knows Production's real ref, which
 * this script does not and must not try to obtain — deliberately
 * populates it. That is a separate, unavoidable setup decision; this file
 * cannot make it on anyone's behalf.
 *
 * ── MIXED TARGETS ───────────────────────────────────────────────────────
 * A loopback Auth URL with a remote database, or the reverse, is always
 * refused. A database being local says nothing about whether Auth/
 * Storage is, and vice versa — both must independently be local, or both
 * must independently be remote-and-approved.
 *
 * ── EVERYTHING ELSE ─────────────────────────────────────────────────────
 * A private-network address (e.g. a LAN IP), a custom domain, a proxy, or
 * any URL this file can't parse is refused outright — never guessed at,
 * and never treated as "probably local" just because it isn't a public
 * hosted Supabase URL.
 */

/** Supabase project refs are always exactly 20 lowercase alphanumeric characters. */
const PROJECT_REF_PATTERN = /^[a-z0-9]{20}$/;

function normalizeRef(ref: string): string {
  return ref.trim().toLowerCase();
}

function isValidRef(ref: string): boolean {
  return PROJECT_REF_PATTERN.test(ref);
}

function tryParseUrl(value: string | undefined): URL | null {
  if (!value) return null;
  try {
    return new URL(value.trim());
  } catch {
    return null;
  }
}

/**
 * True only for an actual loopback address — 127.0.0.0/8, ::1, or the
 * hostname "localhost". Deliberately excludes private-network addresses
 * (e.g. 10.x/172.16-31.x/192.168.x LAN IPs) and anything else that merely
 * "looks like" local development: those are reachable from other devices
 * on the same network, which a genuine loopback address is not — see this
 * file's header comment for what that distinction does and does not
 * prove (it rules out a direct remote connection string, not a tunnel or
 * proxy sitting on the loopback port).
 */
function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host === "localhost" || host === "::1" || host === "[::1]") return true;
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const first = Number(ipv4Match[1]);
    return first === 127 && ipv4Match.slice(2).every((octet) => Number(octet) <= 255);
  }
  return false;
}

export type ApiUrlClassification =
  | { kind: "local" }
  | { kind: "hosted"; ref: string }
  | { kind: "unrecognized" };

/** Classifies NEXT_PUBLIC_SUPABASE_URL as local (loopback), a recognized hosted project, or unrecognized. */
export function classifySupabaseApiUrl(url: string | undefined): ApiUrlClassification {
  const parsed = tryParseUrl(url);
  if (!parsed) return { kind: "unrecognized" };

  if (isLoopbackHost(parsed.hostname)) {
    return { kind: "local" };
  }

  if (parsed.protocol !== "https:") return { kind: "unrecognized" };
  const match = parsed.hostname.match(/^([a-z0-9]{20})\.supabase\.co$/i);
  if (!match) return { kind: "unrecognized" };
  const ref = normalizeRef(match[1]);
  return isValidRef(ref) ? { kind: "hosted", ref } : { kind: "unrecognized" };
}

export type DatabaseUrlClassification =
  | { kind: "local" }
  | { kind: "hosted"; ref: string; connectionKind: "direct" | "pooler" }
  | { kind: "unrecognized" };

/**
 * Classifies DATABASE_URL as local (loopback), a recognized hosted
 * Supabase project (direct: db.<ref>.supabase.co, or pooler:
 * aws-<n>-<region>.pooler.supabase.com with a postgres.<ref> username),
 * or unrecognized. The pooler username is decoded with
 * `decodeURIComponent` (URL's own `.username` getter leaves it
 * percent-encoded) so an encoded username is compared correctly; a
 * username that fails to decode is treated as unrecognized.
 */
export function classifyDatabaseUrl(url: string | undefined): DatabaseUrlClassification {
  const parsed = tryParseUrl(url);
  if (!parsed) return { kind: "unrecognized" };
  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    return { kind: "unrecognized" };
  }

  if (isLoopbackHost(parsed.hostname)) {
    return { kind: "local" };
  }

  const directMatch = parsed.hostname.match(/^db\.([a-z0-9]{20})\.supabase\.co$/i);
  if (directMatch) {
    const ref = normalizeRef(directMatch[1]);
    return isValidRef(ref) ? { kind: "hosted", ref, connectionKind: "direct" } : { kind: "unrecognized" };
  }

  const isPoolerHost = /^aws-\d+-[a-z0-9-]+\.pooler\.supabase\.(?:com|co)$/i.test(parsed.hostname);
  if (isPoolerHost) {
    let username: string;
    try {
      username = decodeURIComponent(parsed.username ?? "");
    } catch {
      return { kind: "unrecognized" };
    }
    const userMatch = username.match(/^postgres\.([a-z0-9]{20})$/i);
    if (userMatch) {
      const ref = normalizeRef(userMatch[1]);
      return isValidRef(ref)
        ? { kind: "hosted", ref, connectionKind: "pooler" }
        : { kind: "unrecognized" };
    }
  }

  return { kind: "unrecognized" };
}

export class SeedTargetNotAllowedError extends Error {}

export interface SeedTargetConfig {
  /** NEXT_PUBLIC_SUPABASE_URL — the Auth/Storage write target. */
  supabaseApiUrl: string | undefined;
  /** DATABASE_URL — the actual Postgres write target. */
  databaseUrl: string | undefined;
  /** SEED_ALLOWED_SUPABASE_PROJECT_REF — required only for the remote path. */
  allowedProjectRef: string | undefined;
  /** SEED_ALLOW_REMOTE_TARGET — must be exactly "true" to seed any hosted (non-local) project at all. */
  allowRemoteTarget: string | undefined;
  /**
   * SEED_BLOCKED_SUPABASE_PROJECT_REFS — optional, comma-separated,
   * remote-path only. A ref listed here is refused unconditionally, even
   * if it matches `allowedProjectRef` exactly. Empty by default;
   * populating it with Production's real ref is a deliberate step for
   * whoever knows that value, not something this guard infers.
   */
  blockedProjectRefs: string | undefined;
}

/**
 * Throws `SeedTargetNotAllowedError` unless the seed target is either
 * (a) fully local — both the Auth/Storage URL and the database URL
 * resolve to a loopback host — or (b) fully remote, explicitly opted
 * into via `allowRemoteTarget`, internally consistent across Auth/
 * database/allowlist, and not on the blocklist. Call this before any
 * other seeding work happens — before any Auth, Storage, or database
 * call.
 */
export function assertSeedTargetIsAllowed(config: SeedTargetConfig): void {
  const api = classifySupabaseApiUrl(config.supabaseApiUrl);
  const db = classifyDatabaseUrl(config.databaseUrl);

  if (api.kind === "unrecognized") {
    throw new SeedTargetNotAllowedError(
      "Refusing to seed: NEXT_PUBLIC_SUPABASE_URL is missing or is not a recognized target — " +
        "neither a loopback URL (http://127.0.0.1:54321, the Supabase CLI's local stack) nor a " +
        "hosted https://<project-ref>.supabase.co URL. Nothing else is guessed at — see " +
        ".env.example and the README's Live demo section.",
    );
  }
  if (db.kind === "unrecognized") {
    throw new SeedTargetNotAllowedError(
      "Refusing to seed: DATABASE_URL is missing or is not a recognized target — neither a " +
        "loopback connection (postgresql://...@127.0.0.1:54322/..., the Supabase CLI's local " +
        "stack) nor a recognized Supabase direct or pooler connection format. A private-network " +
        "address, a custom domain, or a proxy is refused rather than guessed at — see " +
        ".env.example and the README's Live demo section.",
    );
  }

  if (api.kind === "local" && db.kind === "local") {
    // Both targets are loopback addresses — structurally unreachable from
    // outside this machine. No further check adds anything here.
    return;
  }

  if (api.kind === "local" || db.kind === "local") {
    throw new SeedTargetNotAllowedError(
      "Refusing to seed: NEXT_PUBLIC_SUPABASE_URL and DATABASE_URL must either both be local " +
        "(the Supabase CLI's loopback stack) or both be the same remote project — a local " +
        "database does not prove Auth/Storage is local, and the reverse doesn't either.",
    );
  }

  // Both are "hosted" from here on.
  if (config.allowRemoteTarget !== "true") {
    throw new SeedTargetNotAllowedError(
      "Refusing to seed: this target is a remote, hosted Supabase project, and " +
        "SEED_ALLOW_REMOTE_TARGET is not set to \"true\". Prefer running `supabase start` and " +
        "seeding the resulting local stack instead — see the README. If you specifically intend " +
        "to seed a remote project, set SEED_ALLOW_REMOTE_TARGET=true and " +
        "SEED_ALLOWED_SUPABASE_PROJECT_REF deliberately; see .env.example for what that can and " +
        "cannot prove.",
    );
  }

  if (!config.allowedProjectRef || !isValidRef(normalizeRef(config.allowedProjectRef))) {
    throw new SeedTargetNotAllowedError(
      "Refusing to seed: SEED_ALLOWED_SUPABASE_PROJECT_REF is not set to a valid Supabase " +
        "project ref. Set it yourself, deliberately, after independently confirming which " +
        "project you intend to seed — see .env.example. (This message does not suggest a value " +
        "on purpose: copying whatever is currently configured would defeat the point of this " +
        "check if that configuration is itself wrong.)",
    );
  }
  const allowedRef = normalizeRef(config.allowedProjectRef);

  if (api.ref !== db.ref) {
    throw new SeedTargetNotAllowedError(
      `Refusing to seed: the Auth/Storage project (from NEXT_PUBLIC_SUPABASE_URL) and the ` +
        `database project (from DATABASE_URL, a ${db.connectionKind} connection) do not match. ` +
        "Seeding requires both to name the exact same Supabase project.",
    );
  }

  if (api.ref !== allowedRef) {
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
          "blocklist is never overridden by SEED_ALLOWED_SUPABASE_PROJECT_REF or " +
          "SEED_ALLOW_REMOTE_TARGET agreeing with it.",
      );
    }
  }
}
