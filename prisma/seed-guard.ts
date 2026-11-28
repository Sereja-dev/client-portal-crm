/**
 * Prevents `npm run db:seed` from ever running against an unintended
 * Supabase project — most importantly, Production — by default.
 *
 * A `NODE_ENV === "production"` check was considered and rejected: Vercel
 * sets `NODE_ENV=production` for every deployment it builds, Preview
 * included, not only the Production target — so that check would both
 * fail to catch a real Production run triggered through any means that
 * doesn't go through Vercel's own build (e.g. a developer's machine with
 * `DATABASE_URL`/`NEXT_PUBLIC_SUPABASE_URL` pointed at the live project)
 * and would incorrectly block legitimate non-Production uses where
 * `NODE_ENV` happens to be "production". A hostname/URL-pattern check was
 * also rejected for the same reason this guard exists at all: it would
 * need to hardcode knowledge of which project ref *is* Production, which
 * is itself something this script should never need to know.
 *
 * Instead: seeding requires an explicit, separate opt-in — the operator
 * must set `SEED_ALLOWED_SUPABASE_PROJECT_REF` to the exact Supabase
 * project ref (the subdomain in `https://<ref>.supabase.co`) they intend
 * to seed. Seeding refuses to run unless the configured `DATABASE_URL`'s
 * resolved Supabase project matches that explicit allowlist value. A
 * developer seeding their own local/dev project sets this once in their
 * own `.env`; nobody sets it to Production's ref by accident, because
 * setting it at all requires deliberately typing that exact value in.
 */

const SUPABASE_PROJECT_REF_PATTERN = /^https:\/\/([a-z0-9-]+)\.supabase\.co\/?$/i;

export function extractSupabaseProjectRef(supabaseUrl: string | undefined): string | null {
  if (!supabaseUrl) return null;
  const match = supabaseUrl.trim().match(SUPABASE_PROJECT_REF_PATTERN);
  return match ? match[1].toLowerCase() : null;
}

export class SeedTargetNotAllowedError extends Error {}

/**
 * Throws `SeedTargetNotAllowedError` unless the caller has explicitly
 * allowlisted the exact Supabase project the current environment points
 * at. Call this before any other seeding work happens.
 */
export function assertSeedTargetIsAllowed(
  supabaseUrl: string | undefined,
  allowedProjectRef: string | undefined,
): void {
  const actualRef = extractSupabaseProjectRef(supabaseUrl);

  if (!actualRef) {
    throw new SeedTargetNotAllowedError(
      "Refusing to seed: NEXT_PUBLIC_SUPABASE_URL is missing or not a recognizable " +
        "https://<project-ref>.supabase.co URL.",
    );
  }

  if (!allowedProjectRef) {
    throw new SeedTargetNotAllowedError(
      `Refusing to seed project "${actualRef}": SEED_ALLOWED_SUPABASE_PROJECT_REF is not set. ` +
        `Set it to "${actualRef}" in your .env to confirm this is the project you intend to seed ` +
        "(see .env.example). This check exists so seeding never runs against an unintended " +
        "project, including Production, by accident.",
    );
  }

  if (allowedProjectRef.trim().toLowerCase() !== actualRef) {
    throw new SeedTargetNotAllowedError(
      `Refusing to seed project "${actualRef}": it does not match ` +
        `SEED_ALLOWED_SUPABASE_PROJECT_REF ("${allowedProjectRef}").`,
    );
  }
}
