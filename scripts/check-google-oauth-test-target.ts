import { loadEnvConfig } from "@next/env";
import { classifySupabaseApiUrl, classifyDatabaseUrl } from "../prisma/seed-guard";

/**
 * Google OAuth real-provider test preparation — a disposable, read-only
 * preflight check. Run this (via `npx tsx scripts/check-google-oauth-test-target.ts`)
 * immediately before starting `next dev` for a real Google sign-in test,
 * and refuse to proceed unless every target this app — or the Prisma CLI
 * commands a real test also needs (`prisma migrate`, `prisma db seed`) —
 * would actually talk to is a loopback address.
 *
 * WHAT THIS DOES NOT PROVE: a loopback hostname is not proof the
 * destination isn't Production. A tunnel, an SSH port-forward, or a
 * local proxy can bind 127.0.0.1/localhost and silently relay everything
 * behind it to anywhere, including Production — from inside this process
 * a tunneled loopback connection is indistinguishable from a genuinely
 * local one. This script cannot detect that, and does not claim to (see
 * prisma/seed-guard.ts's own header comment, which documents the exact
 * same limitation for `npm run db:seed` — this script reuses that same
 * classification logic and inherits the same honest boundary). If you
 * are running such a tunnel or proxy, this check does not protect you.
 *
 * TWO DIFFERENT ENV-LOADING MECHANISMS, DELIBERATELY RECONCILED HERE:
 * `next dev` loads env files through @next/env's loadEnvConfig() — the
 * full cascade `process.env > .env.development.local > .env.local >
 * .env.development > .env` (Next.js's own documented order). But
 * `prisma.config.ts` (used by `prisma migrate`/`prisma db seed`, i.e.
 * `npm run db:seed`) only calls plain `import "dotenv/config"`, which
 * loads *only* `.env` — it has no notion of `.env.local` or
 * `.env.development.local` at all. A value placed only in
 * `.env.development.local` would be correctly picked up by `next dev`
 * but SILENTLY IGNORED by `prisma db seed`/`prisma migrate`, which would
 * then fall through to whatever `.env` (or your shell's already-exported
 * `process.env`) says instead — a real, demonstrated gap, not a
 * hypothetical one. This script therefore uses the SAME loader `next
 * dev` itself uses (`@next/env`'s `loadEnvConfig`, the function Next.js's
 * own docs recommend reusing for exactly this kind of external script),
 * so what this script checks matches what `next dev` will actually use —
 * but because the Prisma CLI's own narrower loading does NOT match that,
 * the safe, uniform fix is to `export` the required variables directly
 * in your shell session before running EITHER `next dev` OR `prisma
 * migrate`/`npm run db:seed`: an already-exported `process.env` value is
 * the highest-priority source for both Next.js's cascade and plain
 * dotenv's (non-overriding) default behavior, so it is read identically
 * by both tools. Do not rely on `.env.development.local` alone if you
 * will also run `prisma migrate` or `npm run db:seed` against the test
 * stack.
 *
 * Checks DIRECT_URL as well as DATABASE_URL — prisma.config.ts's own
 * comment states CLI operations (validate, generate, migrate, seed) use
 * DIRECT_URL, a separate, non-pooled connection string from the
 * application runtime's own DATABASE_URL (src/lib/prisma.ts). Both must
 * independently resolve to loopback; checking only one would leave
 * migrations/seeding unverified even when the running app looks safe.
 */

const { loadedEnvFiles } = loadEnvConfig(process.cwd(), true);

function fail(message: string): never {
  console.error(`REFUSED — ${message}`);
  process.exit(1);
}

/** Mirrors seed-guard.ts's own (private) isLoopbackHost — duplicated here, not imported, to avoid touching that file for this unrelated, disposable script. */
function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host === "localhost" || host === "::1" || host === "[::1]") return true;
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  return Boolean(ipv4Match) && Number(ipv4Match![1]) === 127;
}

console.log(`Working directory: ${process.cwd()}`);
if (loadedEnvFiles.length === 0) {
  console.log("No .env* file was found here (checking process.env / shell-exported values only).");
} else {
  console.log("Env files loaded, in precedence order (paths only, no values printed):");
  for (const file of loadedEnvFiles) {
    console.log(`  - ${file.path}`);
  }
}

const api = classifySupabaseApiUrl(process.env.NEXT_PUBLIC_SUPABASE_URL);
if (api.kind !== "local") {
  fail(
    "NEXT_PUBLIC_SUPABASE_URL does not resolve to a loopback address (127.0.0.1/::1/localhost — " +
      "the Supabase CLI's local stack). A real Google OAuth test must never run against a hosted " +
      "project. Export it directly in your shell session (highest priority for both `next dev` " +
      "and the Prisma CLI) rather than relying on a single .env* file.",
  );
}

const db = classifyDatabaseUrl(process.env.DATABASE_URL);
if (db.kind !== "local") {
  fail(
    "DATABASE_URL (the application runtime's own connection — src/lib/prisma.ts) does not " +
      "resolve to a loopback address. A local Auth stack with a remote database (or the reverse) " +
      "is refused outright — both must independently be the local Supabase CLI stack.",
  );
}

const directDb = classifyDatabaseUrl(process.env.DIRECT_URL);
if (directDb.kind !== "local") {
  fail(
    "DIRECT_URL (the non-pooled connection prisma.config.ts uses for `prisma migrate`/" +
      "`npm run db:seed`) does not resolve to a loopback address. DATABASE_URL being local does " +
      "not make this safe — the CLI commands you would run to set up test data use DIRECT_URL, " +
      "not DATABASE_URL, and that has not been verified.",
  );
}

if (process.env.GOOGLE_AUTH_ENABLED !== "true") {
  fail('GOOGLE_AUTH_ENABLED is not set to exactly "true" — the Google button will not even render.');
}

const appBaseUrl = process.env.APP_BASE_URL;
if (appBaseUrl) {
  let parsed: URL;
  try {
    parsed = new URL(appBaseUrl);
  } catch {
    fail(`APP_BASE_URL ("${appBaseUrl}") is not a valid URL.`);
  }
  if (!isLoopbackHostname(parsed!.hostname)) {
    fail(
      `APP_BASE_URL ("${appBaseUrl}") does not resolve to a loopback address. This is the base ` +
        "URL signInWithGoogle() uses to build the OAuth callback URL — it must point at this " +
        "machine's own local dev server, never a real domain.",
    );
  }
}

console.log(
  "OK — NEXT_PUBLIC_SUPABASE_URL, DATABASE_URL, DIRECT_URL, and APP_BASE_URL (if set) all resolve to loopback addresses.",
);
console.log(
  "This does NOT prove the destination isn't Production — only that it isn't a direct remote " +
    "connection string. A tunnel or proxy bound to a loopback address would look identical to " +
    "this check and is not detectable from here.",
);
