#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

export DENDRO_LITE_ROOT
DENDRO_LITE_ROOT=${DENDRO_LITE_ROOT:-/var/lib/dendro-stage-lite}
project=dendro-stage-lite
generation_pattern='^[a-f0-9]{12}-[a-f0-9]{12}$'

fail() { printf '%s\n' "$*" >&2; exit 1; }

if [[ ! "$DENDRO_LITE_ROOT" =~ ^/[a-zA-Z0-9_./-]+$ ||
      "$(realpath -m -- "$DENDRO_LITE_ROOT")" != "$DENDRO_LITE_ROOT" ||
      "$DENDRO_LITE_ROOT" == / ]]; then
  fail 'Use an absolute, dedicated staging state directory'
fi

preflight() {
  local mount_path=$DENDRO_LITE_ROOT cpu_info memory_kib disk_mib load5 architecture
  [[ $EUID -eq 0 ]] || fail 'Run as the staging operator with sudo'
  for tool in docker flock openssl curl sha256sum; do
    command -v "$tool" >/dev/null || fail "Missing staging prerequisite: $tool"
  done
  docker compose version >/dev/null
  read -r architecture cpu_info < <(docker info --format '{{.Architecture}} {{.CgroupVersion}}')
  [[ "$architecture" == x86_64 || "$architecture" == amd64 ]] || fail 'This staging bundle requires Linux amd64'
  [[ "$cpu_info" == 2 ]] || fail 'Staging resource checks require cgroup v2'
  while [[ ! -d "$mount_path" ]]; do mount_path=$(dirname "$mount_path"); done
  memory_kib=$(awk '/^MemAvailable:/ { print $2 }' /proc/meminfo)
  disk_mib=$(df -Pm "$mount_path" | awk 'NR == 2 { print $4 }')
  load5=$(awk '{ print $2 }' /proc/loadavg)
  local cpus
  cpus=$(nproc)
  printf 'CPU %s, load5 %s, MemAvailable %s MiB, free disk %s MiB\n' "$cpus" "$load5" "$((memory_kib / 1024))" "$disk_mib"
  ((memory_kib >= 1280 * 1024)) || fail 'Stage requires at least 1280 MiB available memory before activation'
  ((disk_mib >= 10240)) || fail 'Stage requires 10 GiB free at its state directory'
  awk -v average="$load5" -v cores="$cpus" 'BEGIN { exit !(average <= cores * 0.70) }' ||
    fail 'Host load exceeds the staging preflight threshold'
  local docker_root
  docker_root=$(docker info --format '{{.DockerRootDir}}')
  disk_mib=$(df -Pm "$docker_root" | awk 'NR == 2 { print $4 }')
  ((disk_mib >= 10240)) || fail 'Docker storage requires 10 GiB free before loading the bundle'
}

read_generation() {
  local target
  if [[ ! -L "$DENDRO_LITE_ROOT/$1" ]]; then return 0; fi
  target=$(readlink -- "$DENDRO_LITE_ROOT/$1")
  [[ "$target" == generations/* && "${target#generations/}" =~ $generation_pattern ]] ||
    fail 'Invalid staging generation pointer'
  printf '%s\n' "${target#generations/}"
}

pick_generation() {
  local pointer=$1 generation=$2 temporary
  temporary="$DENDRO_LITE_ROOT/.${pointer}.${generation}"
  ln -s -- "generations/$generation" "$temporary"
  mv -Tf -- "$temporary" "$DENDRO_LITE_ROOT/$pointer"
}

compose() {
  local generation=$1
  shift
  [[ "$generation" =~ $generation_pattern ]] || fail 'Invalid staging generation'
  local release="$DENDRO_LITE_ROOT/generations/$generation"
  [[ -s "$release/release.env" && -s "$release/compose.yaml" ]] || fail 'Staging generation is incomplete'
  DENDRO_LITE_GENERATION="$generation" DENDRO_LITE_RELEASE="$release" \
    docker compose --project-name "$project" --env-file "$release/release.env" -f "$release/compose.yaml" "$@"
}

current_generation() {
  local generation
  generation=$(read_generation live)
  [[ -n "$generation" ]] || fail 'No active staging release'
  printf '%s\n' "$generation"
}

initialize_secrets() {
  local dir="$DENDRO_LITE_ROOT/secrets" name
  install -d -m 700 "$dir" "$DENDRO_LITE_ROOT/generations" "$DENDRO_LITE_ROOT/backups"
  for name in db-admin db-app db-migrator; do
    if [[ ! -s "$dir/$name" ]]; then
      openssl rand -hex 24 > "$dir/$name"
    fi
  done
  for name in db-app db-migrator; do
    chgrp 10001 "$dir/$name"
    chmod 640 "$dir/$name"
  done
  if [[ ! -s "$dir/tls-cert.pem" && ! -s "$dir/tls-key.pem" ]]; then
    openssl req -x509 -newkey rsa:2048 -nodes -days 90 -subj /CN=localhost \
      -addext subjectAltName=IP:127.0.0.1 -keyout "$dir/tls-key.pem" -out "$dir/tls-cert.pem" >/dev/null 2>&1
  fi
  [[ -s "$dir/tls-key.pem" ]] && openssl x509 -checkend 3600 -noout -in "$dir/tls-cert.pem" >/dev/null ||
    fail 'Replace expired or incomplete staging TLS material before activation'
  chgrp 10001 "$dir/tls-key.pem"
  chmod 640 "$dir/tls-key.pem"
  chmod 644 "$dir/tls-cert.pem"
}

write_backup() {
  local generation=$1 output=$2
  compose "$generation" exec -T database pg_dump -U postgres -d dendro_stage -Fc > "$output.partial" ||
    { rm -f -- "$output.partial"; return 1; }
  compose "$generation" exec -T database pg_restore --list < "$output.partial" >/dev/null ||
    { rm -f -- "$output.partial"; return 1; }
  mv -- "$output.partial" "$output"
}

backup() {
  local generation=$1 stamp
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  local output="$DENDRO_LITE_ROOT/backups/$generation-$stamp-$(openssl rand -hex 3).dump"
  write_backup "$generation" "$output"
  printf '%s\n' "$output"
}

verify_bundle() {
  local bundle=$1
  (
    cd "$bundle"
    local expected='compose.yaml images.tar.gz init.sql release.env revision'
    local manifest
    manifest=$(awk 'NF == 2 && length($1) == 64 && $1 !~ /[^a-f0-9]/ { print $2 }' SHA256SUMS | sort | paste -sd ' ' -)
    [[ "$manifest" == "$expected" ]] || fail 'Invalid staging bundle manifest'
    sha256sum --strict --check SHA256SUMS >/dev/null
    local revision
    revision=$(cat revision)
    [[ "$revision" =~ ^[a-f0-9]{40}$ ]] || fail 'Invalid release revision'
    diff -u <(printf 'DENDRO_LITE_WEB_IMAGE=dendro-stage-lite-web:%s\nDENDRO_LITE_DATABASE_IMAGE=dendro-stage-lite-db:%s\n' \
      "$revision" "$revision") release.env >/dev/null || fail 'Release image names do not match the revision'
    printf '%s\n' "$revision"
  )
}

bring_up() {
  local generation=$1
  compose "$generation" up -d --no-build --pull never --wait --wait-timeout 90 database web
  curl --silent --show-error --fail --max-time 8 \
    --unix-socket "$DENDRO_LITE_ROOT/generations/$generation/runtime/stage.sock" \
    --cacert "$DENDRO_LITE_ROOT/secrets/tls-cert.pem" \
    https://127.0.0.1:4443/api/v1/market/catalog >/dev/null
}

deploy_bundle() (
  local bundle=$1 snapshot=${2:-} revision current previous candidate candidate_dir
  local phase=none old_web='' complete=0
  revision=$(verify_bundle "$bundle")
  preflight
  current=$(read_generation live)
  previous=$(read_generation previous)
  if [[ -z "$current" && -n "$(docker ps -aq --filter "label=com.docker.compose.project=$project")" ]]; then
    fail 'Existing staging containers lack an active release pointer; inspect that project before retrying'
  fi
  if [[ -n "$snapshot" && -z "$current" && ! -s "$DENDRO_LITE_ROOT/recovery/accounts.json" ]]; then
    fail 'Restore the private synthetic account file into recovery/accounts.json first'
  fi
  initialize_secrets
  docker load --input "$bundle/images.tar.gz" >/dev/null
  candidate="${revision:0:12}-$(openssl rand -hex 6)"
  candidate_dir="$DENDRO_LITE_ROOT/generations/$candidate"
  install -d -m 700 "$candidate_dir"
  install -d -m 700 -o 10001 -g 10001 "$candidate_dir/runtime" "$candidate_dir/fixtures"
  install -m 600 "$bundle/compose.yaml" "$bundle/release.env" "$bundle/revision" "$candidate_dir/"
  install -m 644 "$bundle/init.sql" "$candidate_dir/init.sql"

  recover_deploy() {
    local status=$?
    if [[ "$complete" == 1 || "$status" == 0 ]]; then return; fi
    set +e
    if [[ "$phase" == candidate ]]; then
      compose "$candidate" down --timeout 12 >/dev/null
    fi
    if [[ "$phase" != none && -n "$current" ]]; then
      if [[ -n "$old_web" ]]; then
        bring_up "$current" || printf 'Previous staging release needs operator recovery.\n' >&2
      else
        compose "$current" stop >/dev/null
      fi
      if [[ -n "$previous" ]]; then pick_generation previous "$previous"; else rm -f -- "$DENDRO_LITE_ROOT/previous"; fi
    fi
    printf 'Staging activation did not complete. Saved generations and backups were retained.\n' >&2
  }
  trap recover_deploy EXIT

  if [[ -n "$current" ]]; then
    old_web=$(compose "$current" ps --status running -q web)
    phase=old
    compose "$current" stop web >/dev/null
    if [[ -z "$snapshot" ]]; then
      compose "$current" up -d --no-build --pull never --wait --wait-timeout 90 database
      snapshot=$(backup "$current")
    fi
    install -m 600 -o 10001 -g 10001 \
      "$DENDRO_LITE_ROOT/generations/$current/fixtures/accounts.json" "$candidate_dir/fixtures/accounts.json"
    compose "$current" down --timeout 12
  elif [[ -n "$snapshot" ]]; then
    install -m 600 -o 10001 -g 10001 \
      "$DENDRO_LITE_ROOT/recovery/accounts.json" "$candidate_dir/fixtures/accounts.json"
  fi
  phase=candidate
  compose "$candidate" up -d --no-build --pull never --wait --wait-timeout 90 database
  if [[ -n "$snapshot" ]]; then
    compose "$candidate" exec -T database pg_restore -U postgres --clean --if-exists --exit-on-error \
      -d dendro_stage < "$snapshot"
  fi
  compose "$candidate" run --rm --no-deps --pull never setup initialize
  bring_up "$candidate"
  if [[ -n "$current" ]]; then pick_generation previous "$current"; fi
  pick_generation live "$candidate"
  complete=1
  printf 'Isolated staging active at %s (%s)\n' "$candidate" "$revision"
)

rollback() {
  local current previous
  current=$(current_generation)
  previous=$(read_generation previous)
  [[ -n "$previous" && "$previous" != "$current" ]] || fail 'No previous staging generation'
  compose "$current" down --timeout 12
  if bring_up "$previous"; then
    pick_generation previous "$current"
    pick_generation live "$previous"
    printf 'Staging returned to generation %s\n' "$previous"
  else
    compose "$previous" down --timeout 12
    bring_up "$current" || fail 'Staging needs operator recovery; data volumes are retained'
    fail 'Previous generation failed verification; current staging was restarted'
  fi
}

monitor() {
  local generation=$1 service id usage peak limit oom status=0
  for service in database web; do
    id=$(compose "$generation" ps --status running -q "$service")
    [[ -n "$id" ]] || { printf 'Stage %s is offline\n' "$service"; status=1; continue; }
    read -r usage peak limit oom < <(docker exec "$id" sh -ec '
      current=$(cat /sys/fs/cgroup/memory.current)
      peak=$(cat /sys/fs/cgroup/memory.peak)
      limit=$(cat /sys/fs/cgroup/memory.max)
      oom=$(awk '\''$1 == "oom" {print $2}'\'' /sys/fs/cgroup/memory.events)
      printf "%s %s %s %s\n" "$current" "$peak" "$limit" "$oom"
    ')
    docker stats --no-stream --format '{{.Name}} CPU={{.CPUPerc}}' "$id"
    printf '%s current=%s peak=%s limit=%s oom=%s (bytes)\n' "$service" "$usage" "$peak" "$limit" "$oom"
    if [[ "$limit" == max ]] || ((usage * 100 > limit * 85 || oom != 0)); then status=1; fi
    if [[ "$(docker inspect --format '{{.State.OOMKilled}} {{.State.Health.Status}}' "$id")" != 'false healthy' ]]; then status=1; fi
  done
  df -h "$DENDRO_LITE_ROOT"
  awk '/^MemAvailable:/ {printf "Host MemAvailable %.0f MiB\n", $2 / 1024}' /proc/meminfo
  awk '{printf "Host load5 %s\n", $2}' /proc/loadavg
  local used
  used=$(df -P "$DENDRO_LITE_ROOT" | awk 'NR==2 {sub(/%/,"",$5); print $5}')
  if ((used >= 80)); then status=1; fi
  return "$status"
}

action=${1:-}
if [[ "$action" == preflight ]]; then preflight; exit; fi
[[ $EUID -eq 0 ]] || fail 'Run as the staging operator with sudo'
[[ "$action" == deploy || "$action" == restore || -d "$DENDRO_LITE_ROOT" ]] || fail 'Staging state directory does not exist'
install -d -m 700 "$DENDRO_LITE_ROOT"
[[ "$(stat -c %u "$DENDRO_LITE_ROOT")" == 0 ]] || fail 'Staging state must be root-owned'
exec 9>"$DENDRO_LITE_ROOT/.lock"
flock -n 9 || fail 'Another staging operation is in progress'

case "$action" in
  deploy) [[ $# == 2 ]] || fail 'Usage: manage.sh deploy BUNDLE_DIRECTORY'; deploy_bundle "$(realpath -- "$2")" ;;
  restore)
    [[ $# == 3 ]] || fail 'Usage: manage.sh restore BUNDLE_DIRECTORY BACKUP_FILE'
    archive=$(realpath -- "$3")
    [[ "$archive" == "$DENDRO_LITE_ROOT"/backups/*.dump && -f "$archive" &&
       "$(dirname "$archive")" == "$DENDRO_LITE_ROOT/backups" && "$(stat -c '%u:%a' "$archive")" == 0:600 ]] ||
      fail 'Choose a root-owned 0600 archive from the staging backups directory'
    deploy_bundle "$(realpath -- "$2")" "$archive" ;;
  start) preflight; bring_up "$(current_generation)" ;;
  stop) compose "$(current_generation)" stop ;;
  rollback) rollback ;;
  backup) backup "$(current_generation)" ;;
  monitor) monitor "$(current_generation)" ;;
  moderator) compose "$(current_generation)" run --rm --no-deps --pull never setup moderator ;;
  *) fail 'Usage: manage.sh {preflight|deploy BUNDLE_DIRECTORY|restore BUNDLE_DIRECTORY BACKUP_FILE|start|stop|rollback|backup|monitor|moderator}' ;;
esac
