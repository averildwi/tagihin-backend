#!/usr/bin/env bash
# =============================================================================
# Deploy yang dijalankan DI SERVER Altare (dikirim oleh scripts/deploy-altare.sh).
# Jangan dijalankan manual kecuali untuk rollback.
#
# Pemakaian:
#   sandbox.sh <sha> [--skip-migrate]   pasang /tmp/tagihin-dist-<sha>.tar.gz
#   sandbox.sh --rollback               kembalikan rilis sebelumnya
#
# Env yang bisa dioverride:
#   APP_DIR=/srv/tagihin-backend/app  PM2_APP=tagihin-api
#   HEALTH_URL=http://127.0.0.1:3001/api
# =============================================================================
set -euo pipefail
export PATH="/opt/node24/bin:$PATH"

APP_DIR="${APP_DIR:-/srv/tagihin-backend/app}"
PM2_APP="${PM2_APP:-tagihin-api}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:3001/api}"

STATE_DIR="$APP_DIR/.deploy"
STAGE="$STATE_DIR/staging"
PREV="$STATE_DIR/previous"
LOG="$STATE_DIR/deploy.log"
ITEMS="dist generated prisma package.json package-lock.json RELEASE"

log() { printf '[%s] %s\n' "$(date -u +%H:%M:%SZ)" "$*" | tee -a "$LOG"; }

health_ok() {
  local tries="$1" i code
  for i in $(seq 1 "$tries"); do
    code=$(curl -sS -m 5 -o /tmp/tagihin-health.json -w '%{http_code}' "$HEALTH_URL" 2>/dev/null || true)
    if [ "$code" = "200" ]; then
      log "health OK setelah ${i} percobaan"
      return 0
    fi
    sleep 2
  done
  log "health GAGAL (http=${code:-none})"
  return 1
}

restart_app() {
  pm2 restart "$PM2_APP" --update-env >/dev/null
}

restore_prev() {
  local item
  for item in $ITEMS node_modules; do
    if [ -e "$PREV/$item" ] || [ -L "$PREV/$item" ]; then
      rm -rf "${APP_DIR:?}/$item"
      mv "$PREV/$item" "$APP_DIR/$item"
    fi
  done
}

do_rollback() {
  log "ROLLBACK ke rilis sebelumnya"
  if [ ! -d "$PREV" ] || [ ! -f "$PREV/dist/src/main.js" ]; then
    log "tidak ada rilis sebelumnya - rollback tidak mungkin"
    return 1
  fi
  restore_prev
  if restart_app && health_ok 30; then
    pm2 save >/dev/null 2>&1 || true
    log "ROLLBACK OK"
    return 0
  fi
  log "PERINGATAN: rollback juga tidak sehat - cek: pm2 logs $PM2_APP"
  return 1
}

swap_in() {
  local item
  rm -rf "$PREV"
  mkdir -p "$PREV"
  for item in $ITEMS; do
    if [ -e "$APP_DIR/$item" ] || [ -L "$APP_DIR/$item" ]; then
      mv "$APP_DIR/$item" "$PREV/$item"
    fi
  done
  if [ -d "$STAGE/node_modules" ]; then
    if [ -d "$APP_DIR/node_modules" ]; then
      mv "$APP_DIR/node_modules" "$PREV/node_modules"
    fi
    mv "$STAGE/node_modules" "$APP_DIR/node_modules"
  fi
  for item in $ITEMS; do
    mv "$STAGE/$item" "$APP_DIR/$item"
  done
}

# --- guard -------------------------------------------------------------------
[ -d "$APP_DIR" ] || { echo "APP_DIR tidak valid: $APP_DIR" >&2; exit 2; }
[ -f "$APP_DIR/.env" ] || { echo ".env tidak ada di $APP_DIR" >&2; exit 2; }
pm2 describe "$PM2_APP" >/dev/null 2>&1 || { echo "PM2 app '$PM2_APP' tidak ada - jalankan setup awal dulu" >&2; exit 2; }
mkdir -p "$STATE_DIR"

if [ "${1:-}" = "--rollback" ]; then
  do_rollback
  exit $?
fi

SHA="${1:?pemakaian: sandbox.sh <sha> [--skip-migrate]}"
shift
MIGRATE=1
for arg in "$@"; do
  [ "$arg" = "--skip-migrate" ] && MIGRATE=0
done
ARTIFACT="${ARTIFACT:-/tmp/tagihin-dist-$SHA.tar.gz}"

# --- validasi artifact -------------------------------------------------------
[ -f "$ARTIFACT" ] || { log "artifact tidak ada: $ARTIFACT"; exit 2; }
tar -tzf "$ARTIFACT" > "$STATE_DIR/artifact-list.txt"
for must in './dist/src/main.js' './generated/prisma/client.ts' './prisma/schema.prisma'; do
  grep -qx "$must" "$STATE_DIR/artifact-list.txt" \
    || { log "artifact tidak valid: $must tidak ditemukan"; exit 2; }
done

log "mulai deploy $SHA (migrate=$MIGRATE)"

rm -rf "$STAGE"
mkdir -p "$STAGE"
tar -xzf "$ARTIFACT" -C "$STAGE"

# --- dependencies: hanya kalau lockfile berubah ------------------------------
NEW_LOCK_SUM=$(sha256sum "$STAGE/package-lock.json" | awk '{print $1}')
OLD_LOCK_SUM=$(sha256sum "$APP_DIR/package-lock.json" 2>/dev/null | awk '{print $1}' || true)

if [ "$NEW_LOCK_SUM" != "$OLD_LOCK_SUM" ]; then
  log "package-lock berubah -> npm ci di staging (full, supaya prisma CLI tersedia)"
  if ! ( cd "$STAGE" && npm ci --no-audit --no-fund ) >> "$LOG" 2>&1; then
    log "npm ci GAGAL - deploy dibatalkan, rilis lama tidak disentuh"
    rm -rf "$STAGE"
    exit 3
  fi
else
  log "package-lock sama -> lewati npm ci"
  ln -s "$APP_DIR/node_modules" "$STAGE/node_modules"
fi

# --- migrasi: pakai prisma + migrations dari staging -------------------------
if [ "$MIGRATE" = "1" ]; then
  cp "$APP_DIR/.env" "$STAGE/.env"
  chmod 600 "$STAGE/.env"
  log "prisma migrate deploy"
  if ! ( cd "$STAGE" && ./node_modules/.bin/prisma migrate deploy ) >> "$LOG" 2>&1; then
    log "MIGRASI GAGAL - deploy dibatalkan, rilis lama tidak disentuh"
    rm -rf "$STAGE"
    exit 4
  fi
  rm -f "$STAGE/.env"
else
  log "migrasi dilewati"
fi

# symlink node_modules jangan ikut dipindah saat swap
if [ -L "$STAGE/node_modules" ]; then
  rm "$STAGE/node_modules"
fi

# --- tukar rilis -------------------------------------------------------------
log "tukar rilis"
swap_in

log "restart $PM2_APP"
if restart_app && health_ok 30; then
  printf '%s %s\n' "$SHA" "$(date -u +%FT%TZ)" > "$APP_DIR/RELEASE"
  pm2 save >/dev/null 2>&1 || true
  rm -rf "$STAGE"
  log "DEPLOY OK $SHA"
  exit 0
fi

log "health gagal setelah restart - mencoba rollback"
do_rollback || true
rm -rf "$STAGE"
exit 1
