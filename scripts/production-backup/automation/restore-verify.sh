#!/usr/bin/env bash
# Decrypts an encrypted backup with a CI-only VERIFICATION key (never the
# real recovery key — see docs/backup-automation-design.md's "Restore
# verification" section for why these must be different keys, and the
# tradeoff that choice carries), restores it into a disposable target,
# and runs the same kind of sanity checks already proven manually in
# this project's restore rehearsals: row presence and referential
# integrity. Exits non-zero on any failure — a wrong key, a restore
# error, or a failed check all stop the run rather than reporting a
# false pass.
#
# This script is intentionally generic about what it restores and
# checks — the exact SQL for a real database-backup rehearsal (schema →
# roles → data, then referential-integrity queries matching this
# project's own models) differs from the minimal smoke test below, which
# exists to prove the DECRYPT + RESTORE + VERIFY mechanics work with a
# separate key, not to re-prove the dump/restore mechanics themselves
# (already proven repeatedly against the real backup in this project's
# history). Adapt the restore/verify steps to the real backup's actual
# file layout before wiring this into a real CI job.
#
# Tested against fully synthetic data in an isolated disposable Postgres
# container — never against a real backup or real credentials.
#
# Usage: restore-verify.sh <encrypted-backup> <verification-key-file> <target-db-url>
set -euo pipefail

ENCRYPTED_BACKUP="${1:-}"
VERIFICATION_KEY="${2:-}"
TARGET_URL="${3:-}"

if [ -z "$ENCRYPTED_BACKUP" ] || [ -z "$VERIFICATION_KEY" ] || [ -z "$TARGET_URL" ]; then
  echo "Usage: $0 <encrypted-backup> <verification-key-file> <target-db-url>" >&2
  exit 1
fi

TMP_TAR="$(mktemp).tar"
TMP_DIR="$(mktemp -d)"
cleanup() { rm -f "$TMP_TAR"; rm -rf "$TMP_DIR"; }
trap cleanup EXIT

echo "Decrypting with the CI-only verification key (not the real recovery key)..."
age -d -i "$VERIFICATION_KEY" -o "$TMP_TAR" "$ENCRYPTED_BACKUP"
tar -xf "$TMP_TAR" -C "$TMP_DIR"

BACKUP_DIR="$(find "$TMP_DIR" -mindepth 1 -maxdepth 1 -type d | head -1)"
if [ -z "$BACKUP_DIR" ]; then
  echo "Refusing: no directory found inside the decrypted archive." >&2
  exit 1
fi

echo "Restoring roles..."
[ -f "$BACKUP_DIR/roles.sql" ] && psql "$TARGET_URL" -v ON_ERROR_STOP=0 -f "$BACKUP_DIR/roles.sql" >/dev/null

echo "Restoring schema..."
psql "$TARGET_URL" -v ON_ERROR_STOP=1 -f "$BACKUP_DIR/public-schema.sql" >/dev/null

echo "Restoring data..."
psql "$TARGET_URL" -v ON_ERROR_STOP=1 -f "$BACKUP_DIR/all-data.sql" >/dev/null

echo "Verifying: at least one organization and user exist, and no orphaned memberships..."
ORG_COUNT=$(psql "$TARGET_URL" -t -A -c 'SELECT count(*) FROM "Organization";')
USER_COUNT=$(psql "$TARGET_URL" -t -A -c 'SELECT count(*) FROM "User";')
ORPHANS=$(psql "$TARGET_URL" -t -A -c 'SELECT count(*) FROM "Membership" m LEFT JOIN "User" u ON m."userId" = u.id LEFT JOIN "Organization" o ON m."organizationId" = o.id WHERE u.id IS NULL OR o.id IS NULL;')

echo "organizations: $ORG_COUNT, users: $USER_COUNT, orphaned memberships: $ORPHANS"

if [ "$ORPHANS" != "0" ]; then
  echo "VERIFICATION FAILED: orphaned memberships found" >&2
  exit 1
fi
if [ "$ORG_COUNT" = "0" ] || [ "$USER_COUNT" = "0" ]; then
  echo "VERIFICATION FAILED: expected at least one organization and user" >&2
  exit 1
fi

echo "VERIFICATION PASSED"
echo ""
echo "What this proves: the encrypted backup decrypts correctly with the"
echo "verification key, restores without SQL error, and the restored data"
echo "has no dangling Membership references."
echo "What this does NOT prove: that the verification key's own exposure"
echo "is acceptable (it can decrypt every backup ever encrypted for it,"
echo "same as the real key could — see the design doc), that Storage file"
echo "bytes are consistent with this database snapshot, or that this"
echo "specific restored state matches what a human would expect for the"
echo "exact Production state at capture time beyond these two checks."
