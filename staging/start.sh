#!/usr/bin/env bash
set -euo pipefail
umask 077

staging_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
repo_dir=$(cd "$staging_dir/.." && pwd)
export DENDRO_STAGE_STATE=${DENDRO_STAGE_STATE:-"$staging_dir/.runtime"}
mkdir -p "$DENDRO_STAGE_STATE"

settings="$DENDRO_STAGE_STATE/database.env"
if [[ ! -s "$settings" ]]; then
  {
    for key in DENDRO_STAGE_DB_ADMIN DENDRO_STAGE_DB_MIGRATOR DENDRO_STAGE_DB_APP; do
      value=$(openssl rand -hex 24)
      printf '%s=%s\n' "$key" "$value"
    done
  } > "$settings.tmp"
  mv "$settings.tmp" "$settings"
fi

compose=(docker compose --project-name dendro-stage --env-file "$settings" -f "$staging_dir/compose.yaml")
if [[ "${1:-}" == stop ]]; then
  "${compose[@]}" stop
  exit
fi
if [[ ! -s "$DENDRO_STAGE_STATE/key.pem" ]] ||
   ! openssl x509 -checkend 3600 -noout -in "$DENDRO_STAGE_STATE/cert.pem" >/dev/null 2>&1; then
  openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=localhost -addext subjectAltName=IP:127.0.0.1 \
    -keyout "$DENDRO_STAGE_STATE/key.pem" -out "$DENDRO_STAGE_STATE/cert.pem" >/dev/null 2>&1
fi

while IFS='=' read -r key value; do
  case "$key" in
    DENDRO_STAGE_DB_ADMIN|DENDRO_STAGE_DB_MIGRATOR|DENDRO_STAGE_DB_APP)
      [[ "$value" =~ ^[0-9a-f]{48}$ ]] || exit 1
      printf -v "$key" '%s' "$value"
      ;;
    *) exit 1 ;;
  esac
done < "$settings"
export DATABASE_URL="postgresql://dendro_app:$DENDRO_STAGE_DB_APP@127.0.0.1:55433/dendro_stage"
export MIGRATION_DATABASE_URL="postgresql://dendro_migrator:$DENDRO_STAGE_DB_MIGRATOR@127.0.0.1:55433/dendro_stage"
for attempt in 1 2 3; do
  if "${compose[@]}" up -d --wait; then
    break
  fi
  if [[ "$attempt" == 3 ]]; then exit 1; fi
  sleep "$((attempt * 3))"
done
cd "$repo_dir/backend"
npm run migrate
npm run seed:demo
node scripts/seed-catalog-preview.js
unset MIGRATION_DATABASE_URL DENDRO_STAGE_DB_ADMIN DENDRO_STAGE_DB_MIGRATOR DENDRO_STAGE_DB_APP

exec node "$staging_dir/preview.mjs"
