#!/usr/bin/env bash
# One-time generation of this project's backup-encryption keypair (age,
# https://github.com/FiloSottile/age). Refuses if a key already exists
# at the target path — regenerating would silently orphan every backup
# already encrypted with the existing key, since each is only readable
# by its own matching private key.
#
# This script only ever WRITES the private key file; it never uploads,
# prints the private key value, or copies it anywhere. The public key
# (safe to record or share — it cannot decrypt anything on its own) is
# printed once, for the operator to note down if useful.
set -euo pipefail
umask 077

KEY_FILE="${BACKUP_ENCRYPTION_KEY_FILE:-$HOME/secure-backups/aqenra-production-offsite-key/aqenra-backup-key.txt}"
KEY_DIR="$(dirname "$KEY_FILE")"

if ! command -v age-keygen >/dev/null 2>&1; then
  echo "Refusing: age-keygen not found on PATH. Install age (e.g. 'brew install age') first." >&2
  exit 1
fi

if [ -e "$KEY_FILE" ]; then
  echo "Refusing: $KEY_FILE already exists. Not overwriting." >&2
  exit 1
fi

mkdir -p "$KEY_DIR"
chmod 700 "$KEY_DIR"
age-keygen -o "$KEY_FILE"
chmod 600 "$KEY_FILE"

echo ""
echo "Key generated at $KEY_FILE (mode 600, directory mode 700)."
echo "Public key (safe to record/share — cannot decrypt anything on its own):"
age-keygen -y "$KEY_FILE"
echo ""
echo "This private key file is the ONLY way to decrypt any backup encrypted"
echo "with it, and this script never copies it anywhere. Keep at least one"
echo "copy somewhere other than this machine, kept separate from any"
echo "encrypted backup itself — otherwise losing this machine makes every"
echo "backup encrypted with this key permanently unreadable."
