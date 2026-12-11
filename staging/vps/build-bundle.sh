#!/usr/bin/env bash
set -euo pipefail
umask 077

root=$(git rev-parse --show-toplevel)
revision=$(git -C "$root" rev-parse --verify HEAD)
[[ "$revision" =~ ^[a-f0-9]{40}$ ]] || exit 1
output=${1:?Specify the bundle output directory}
mkdir -p "$output"
output=$(realpath "$output")
web="dendro-stage-lite-web:$revision"
database="dendro-stage-lite-db:$revision"

docker build --platform linux/amd64 -f "$root/staging/vps/Dockerfile" -t "$web" "$root"
for attempt in 1 2 3; do
  if docker pull --platform linux/amd64 postgres:18.7-bookworm; then break; fi
  [[ "$attempt" != 3 ]] || exit 1
  sleep "$((attempt * 3))"
done
docker tag postgres:18.7-bookworm "$database"
docker save "$web" "$database" | gzip -1 > "$output/images.tar.gz"
cp "$root/staging/vps/compose.yaml" "$output/compose.yaml"
cp "$root/backend/database/init.sql" "$output/init.sql"
printf '%s\n' "$revision" > "$output/revision"
printf 'DENDRO_LITE_WEB_IMAGE=%s\nDENDRO_LITE_DATABASE_IMAGE=%s\n' "$web" "$database" > "$output/release.env"
(cd "$output"; sha256sum compose.yaml images.tar.gz init.sql release.env revision > SHA256SUMS)
