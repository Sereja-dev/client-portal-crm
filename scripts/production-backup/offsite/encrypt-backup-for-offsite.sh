#!/usr/bin/env bash
# Encrypts an existing Production database backup directory (as produced
# by ../backup-production-db.sh) into a single age-encrypted tarball,
# ready to copy off this machine. Immediately verifies the result with a
# real decrypt round-trip before trusting it, and removes the ciphertext
# again if that check fails rather than leaving an unverified file
# behind.
#
# This script only ever reads the PUBLIC half of the encryption key
# (recomputed on the fly via `age-keygen -y`) to encrypt, and uses the
# private key file only transiently, for its own verification step —
# it never copies, prints, or uploads that key.
set -euo pipefail
umask 077

KEY_FILE="${BACKUP_ENCRYPTION_KEY_FILE:-$HOME/secure-backups/aqenra-production-offsite-key/aqenra-backup-key.txt}"
BACKUP_DIR="${1:-}"

if [ -z "$BACKUP_DIR" ]; then
  echo "Usage: $0 <backup-directory>" >&2
  echo "  e.g. $0 ~/secure-backups/aqenra-production/20261203T155600Z" >&2
  exit 1
fi
if [ ! -d "$BACKUP_DIR" ]; then
  echo "Refusing: $BACKUP_DIR is not a directory." >&2
  exit 1
fi
if [ ! -f "$KEY_FILE" ]; then
  echo "Refusing: encryption key not found at $KEY_FILE. Run generate-backup-encryption-key.sh once first." >&2
  exit 1
fi
if ! command -v age >/dev/null 2>&1; then
  echo "Refusing: age not found on PATH. Install age (e.g. 'brew install age') first." >&2
  exit 1
fi

BACKUP_DIR="$(cd "$BACKUP_DIR" && pwd)"
PARENT_DIR="$(dirname "$BACKUP_DIR")"
NAME="$(basename "$BACKUP_DIR")"
OUT_TAR_AGE="$PARENT_DIR/$NAME.tar.age"
OUT_README="$PARENT_DIR/$NAME.tar.age.README.txt"

if [ -e "$OUT_TAR_AGE" ]; then
  echo "Refusing: $OUT_TAR_AGE already exists. Not overwriting." >&2
  exit 1
fi

PUBLIC_KEY="$(age-keygen -y "$KEY_FILE")"

TMP_TAR="$(mktemp "${TMPDIR:-/tmp}/backup-encrypt.XXXXXX").tar"
VERIFY_TAR="$(mktemp "${TMPDIR:-/tmp}/backup-verify.XXXXXX").tar"
cleanup() { rm -f "$TMP_TAR" "$VERIFY_TAR"; }
trap cleanup EXIT

echo "Archiving $NAME..."
tar -cf "$TMP_TAR" -C "$PARENT_DIR" "$NAME"
PLAINTEXT_SHA="$(shasum -a 256 "$TMP_TAR" | awk '{print $1}')"

echo "Encrypting..."
age -r "$PUBLIC_KEY" -o "$OUT_TAR_AGE" "$TMP_TAR"
chmod 600 "$OUT_TAR_AGE"
CIPHERTEXT_SHA="$(shasum -a 256 "$OUT_TAR_AGE" | awk '{print $1}')"

echo "Verifying via a real decrypt round-trip..."
age -d -i "$KEY_FILE" -o "$VERIFY_TAR" "$OUT_TAR_AGE"
VERIFY_SHA="$(shasum -a 256 "$VERIFY_TAR" | awk '{print $1}')"
if [ "$VERIFY_SHA" != "$PLAINTEXT_SHA" ]; then
  echo "Refusing: round-trip verification failed — decrypted hash does not match the original. Removing the untrusted ciphertext." >&2
  rm -f "$OUT_TAR_AGE"
  exit 1
fi

cat > "$OUT_README" <<EOF
Encrypted off-machine copy of $NAME
$(printf '=%.0s' $(seq 1 $((${#NAME} + 32))))

Encrypted file:   $NAME.tar.age
Encrypted on:     $(date -u +%Y-%m-%dT%H:%M:%SZ)
Encryption tool:  age ($(age --version))

Plaintext tar SHA-256:  $PLAINTEXT_SHA
Ciphertext SHA-256:     $CIPHERTEXT_SHA

Verified immediately after encryption via a full decrypt round-trip —
the decrypted output's SHA-256 matched the plaintext hash above.
Recompute the ciphertext hash after any copy/upload/download and
compare against the value above before trusting that copy.

The decryption key is NOT here and NOT in this backup — see
$KEY_FILE
on this machine (mode 600). Losing that key file without a separate
copy elsewhere makes this specific encrypted backup permanently
unreadable.

To decrypt (on a machine holding that key file):
  age -d -i aqenra-backup-key.txt -o $NAME.tar $NAME.tar.age
  tar -xf $NAME.tar
  shasum -a 256 $NAME.tar   # compare against the plaintext hash above
EOF
chmod 600 "$OUT_README"

echo ""
echo "Encrypted and verified: $OUT_TAR_AGE"
echo "Manifest: $OUT_README"
