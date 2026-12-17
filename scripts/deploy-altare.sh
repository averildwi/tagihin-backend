#!/usr/bin/env bash
# =============================================================================
# Deploy artifact ke sandbox Altare (tanpa Docker).
# Dijalankan di runner CI / mesin lokal; script server dikirim lewat scp.
#
# Pemakaian:
#   ALTARE_HOST=... ALTARE_PORT=... ALTARE_USER=root \
#   ALTARE_SSH_KEY_FILE=~/.ssh/id_altare ALTARE_KNOWN_HOSTS_FILE=~/.ssh/known_hosts_altare \
#     scripts/deploy-altare.sh <sha> <artifact.tgz>
#
#   scripts/deploy-altare.sh --rollback
#
# Env opsional:
#   RUN_MIGRATIONS=0   lewati prisma migrate deploy
# =============================================================================
set -euo pipefail

SHA="${1:?pemakaian: deploy-altare.sh <sha|--rollback> [artifact.tgz]}"
ARTIFACT="${2:-}"

: "${ALTARE_HOST:?ALTARE_HOST belum diset}"
ALTARE_PORT="${ALTARE_PORT:-22}"
ALTARE_USER="${ALTARE_USER:-root}"
ALTARE_SSH_KEY_FILE="${ALTARE_SSH_KEY_FILE:-}"
ALTARE_KNOWN_HOSTS_FILE="${ALTARE_KNOWN_HOSTS_FILE:-}"

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TARGET_SCRIPT="$REPO_ROOT/deploy/altare/sandbox.sh"
[ -f "$TARGET_SCRIPT" ] || { echo "script server tidak ada: $TARGET_SCRIPT" >&2; exit 2; }

SSH=(ssh -p "$ALTARE_PORT" -o BatchMode=yes -o IdentitiesOnly=yes -o ConnectTimeout=20)
SCP=(scp -P "$ALTARE_PORT" -o BatchMode=yes -o IdentitiesOnly=yes -o ConnectTimeout=20)
if [ -n "$ALTARE_SSH_KEY_FILE" ]; then
  SSH+=(-i "$ALTARE_SSH_KEY_FILE")
  SCP+=(-i "$ALTARE_SSH_KEY_FILE")
fi
if [ -n "$ALTARE_KNOWN_HOSTS_FILE" ]; then
  SSH+=(-o "UserKnownHostsFile=$ALTARE_KNOWN_HOSTS_FILE" -o StrictHostKeyChecking=yes)
  SCP+=(-o "UserKnownHostsFile=$ALTARE_KNOWN_HOSTS_FILE" -o StrictHostKeyChecking=yes)
fi

REMOTE_SCRIPT="/tmp/tagihin-altare-deploy.sh"

echo "kirim script target ke $ALTARE_USER@$ALTARE_HOST"
"${SCP[@]}" "$TARGET_SCRIPT" "$ALTARE_USER@$ALTARE_HOST:$REMOTE_SCRIPT"

if [ "$SHA" = "--rollback" ]; then
  echo "rollback di $ALTARE_USER@$ALTARE_HOST"
  "${SSH[@]}" "$ALTARE_USER@$ALTARE_HOST" \
    "bash $REMOTE_SCRIPT --rollback; rc=\$?; rm -f $REMOTE_SCRIPT; exit \$rc"
  exit 0
fi

[ -f "$ARTIFACT" ] || { echo "artifact tidak ada: $ARTIFACT" >&2; exit 2; }

REMOTE_ARTIFACT="/tmp/tagihin-dist-$SHA.tar.gz"
EXTRA=""
if [ "${RUN_MIGRATIONS:-1}" = "0" ]; then
  EXTRA="--skip-migrate"
fi

echo "kirim artifact $(du -h "$ARTIFACT" | cut -f1) ke $ALTARE_HOST"
"${SCP[@]}" "$ARTIFACT" "$ALTARE_USER@$ALTARE_HOST:$REMOTE_ARTIFACT"

echo "deploy $SHA"
"${SSH[@]}" "$ALTARE_USER@$ALTARE_HOST" \
  "if bash $REMOTE_SCRIPT $SHA $EXTRA; then rm -f $REMOTE_ARTIFACT $REMOTE_SCRIPT; else echo 'deploy gagal - artifact disimpan di $REMOTE_ARTIFACT' >&2; exit 1; fi"
