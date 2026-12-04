#!/usr/bin/env bash
# Manual pre-migration Production database backup for Database Environment
# Safety Phase 3 / Google sign-in release prep.
#
# Reuses this repo's own established secret-handling convention: reads
# ONLY from .env.production.db.local (same file scripts/prisma-production.mjs
# requires), never falls back to any other source, never echoes a
# connection string or password, and never widens a file's permissions
# after creation (umask is set before anything is created, not chmod'd
# afterward).
#
# Confirmed empirically before writing this script:
#   - supabase db dump requires a working Docker daemon; this machine has
#     one, but ~/.docker/bin must be on PATH for this script's own
#     subprocess (the user's own interactive shell already has this via
#     ~/.zprofile — the export below is defensive, not a fix for anything
#     broken in normal use).
#   - A password withheld from --db-url and supplied only via a
#     subprocess-scoped PGPASSWORD env var IS correctly forwarded into
#     the dump's container — confirmed by a real, successful dump against
#     a non-production target. No .pgpass file is used or needed, and
#     this script never touches the user's own ~/.pgpass.
#   - The schema-only dump excludes auth/storage entirely (Supabase
#     manages that structure itself); the data-only dump includes
#     auth/storage row data by default. Both are produced below.
set -euo pipefail
umask 077

# Two levels up from this script's own location (scripts/production-backup/)
# to the actual repo root, where .env.production.db.local and
# scripts/prisma-production.mjs live.
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$REPO_ROOT"   # ensures npx finds this repo's own supabase install, and the inline node -e snippets below resolve bare imports (dotenv) against this repo's node_modules regardless of the caller's own cwd
ENV_FILE="${PRODUCTION_ENV_FILE:-$REPO_ROOT/.env.production.db.local}"
BACKUP_ROOT="${PRODUCTION_BACKUP_ROOT:-$HOME/secure-backups/aqenra-production}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BACKUP_DIR="$BACKUP_ROOT/$TIMESTAMP"

export PATH="$HOME/.docker/bin:$PATH"

if [ ! -f "$ENV_FILE" ]; then
  echo "Refusing: $ENV_FILE not found. This script never falls back to any other env file." >&2
  exit 1
fi

echo "Verifying target consistency (no network connection — pure parsing, reusing the already-reviewed guard)..."
VERIFY_RESULT="$(
  ENV_FILE_PATH="$ENV_FILE" node --input-type=module -e '
    import { loadProductionEnv, verifyProjectReferences } from "'"$REPO_ROOT"'/scripts/prisma-production.mjs";
    const envResult = loadProductionEnv({ envFilePath: process.env.ENV_FILE_PATH, inheritedEnv: { NODE_ENV: "production" } });
    if (!envResult.ok) { console.log("FAIL: " + envResult.error); process.exit(1); }
    const verify = verifyProjectReferences({ env: envResult.env });
    if (!verify.ok) { console.log("FAIL: " + verify.error); process.exit(1); }
    console.log("OK");
  ' 2>&1
)" || { echo "Target verification failed — refusing to back up an unverified target:" >&2; echo "$VERIFY_RESULT" >&2; exit 1; }

if [ "$VERIFY_RESULT" != "OK" ]; then
  echo "Target verification did not pass cleanly — refusing: $VERIFY_RESULT" >&2
  exit 1
fi
echo "Target verification passed (internal consistency only — see report for what this does and does not prove)."

# Refuse to reuse or silently overwrite an existing directory — confirmed
# necessary: a connection failure was empirically shown to still leave a
# zero-byte file at the target --file path before failing, so any
# pre-existing directory at this exact path must never be treated as safe
# to write into.
if [ -e "$BACKUP_DIR" ]; then
  echo "Refusing: $BACKUP_DIR already exists. Not overwriting it." >&2
  exit 1
fi
mkdir -p "$BACKUP_DIR"
echo "Backup directory: $BACKUP_DIR (created under umask 077 — already 700, never chmod'd after the fact)"

# On ANY failure after this point, remove the whole (necessarily partial)
# backup directory rather than leave a mix of complete and empty/missing
# files that could be mistaken for a full backup later. Set only now,
# since an earlier failure (missing env file, failed verification) has
# nothing of this script's own making to clean up yet.
BACKUP_SUCCEEDED=0
cleanup_on_failure() {
  unset PGPASSWORD BACKUP_DB_URL_NO_PW
  if [ "$BACKUP_SUCCEEDED" != "1" ] && [ -d "$BACKUP_DIR" ]; then
    echo "Failure detected — removing the partial backup directory so it can't be mistaken for a complete one: $BACKUP_DIR" >&2
    rm -rf "$BACKUP_DIR"
  fi
}
trap cleanup_on_failure EXIT

# Extract DIRECT_URL's components without ever printing the password,
# and build a password-less --db-url. PGPASSWORD is exported only for
# the three dump subprocesses below and explicitly unset by the trap
# above, which fires on success or failure alike.
eval "$(
  ENV_FILE_PATH="$ENV_FILE" node --input-type=module -e '
    import { readFileSync } from "node:fs";
    import dotenv from "dotenv";
    const parsed = dotenv.parse(readFileSync(process.env.ENV_FILE_PATH, "utf8"));
    const u = new URL(parsed.DIRECT_URL);
    const dbUrlNoPassword = `${u.protocol}//${encodeURIComponent(decodeURIComponent(u.username))}@${u.host}${u.pathname}`;
    console.log(`export BACKUP_DB_URL_NO_PW=${JSON.stringify(dbUrlNoPassword)}`);
    console.log(`export PGPASSWORD=${JSON.stringify(decodeURIComponent(u.password))}`);
  '
)"

# Each dump writes to a .partial name first and is only renamed to its
# final name once confirmed non-empty — a dump that fails part-way (an
# interrupted connection, a permission error) is a real, confirmed
# possibility (even a simple connection failure was shown to still create
# an empty file at the target path), so the final filename must never
# exist unless the content behind it was actually checked.
dump_one() {
  local label="$1" final_name="$2" marker="$3"; shift 3
  local partial="$BACKUP_DIR/$final_name.partial"
  echo "$label..."
  npx supabase db dump --db-url "$BACKUP_DB_URL_NO_PW" "$@" --file "$partial"
  local lines
  lines=$(wc -l < "$partial" | tr -d ' ')
  if [ "$lines" -lt 10 ]; then
    echo "Refusing: $final_name came back with only $lines line(s) — treating this as a failed dump, not a small-but-valid one." >&2
    return 1
  fi
  if [ -n "$marker" ] && ! grep -q "$marker" "$partial"; then
    echo "Refusing: $final_name is missing the expected marker ('$marker') — treating this as a failed dump." >&2
    return 1
  fi
  mv "$partial" "$BACKUP_DIR/$final_name"
}

dump_one "Dumping public schema (DDL only; auth/storage excluded by the tool's own default)" \
  "public-schema.sql" 'CREATE TABLE IF NOT EXISTS "public"."_prisma_migrations"'

dump_one "Dumping all table data (includes auth/storage rows, minus their own internal migration-bookkeeping tables; actual coverage depends on the connecting role's privileges — verify in the resulting file's own table list, never assume)" \
  "all-data.sql" "" --data-only

dump_one "Dumping cluster role/grant definitions" \
  "roles.sql" "" --role-only

unset PGPASSWORD BACKUP_DB_URL_NO_PW
BACKUP_SUCCEEDED=1

echo ""
echo "All three files passed their per-file checks at creation time (each was non-empty and, where applicable, contained its expected marker before being accepted). This confirms the files exist and aren't obviously truncated. It does NOT confirm they restore cleanly — only a real rehearsal into a compatible environment does that."
echo "Files are in $BACKUP_DIR, mode 600, directory mode 700."
ls -la "$BACKUP_DIR"
