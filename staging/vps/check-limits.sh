#!/usr/bin/env bash
set -euo pipefail

for tuple in 'web 268435456 400000000' 'database 536870912 350000000'; do
  read -r service memory cpu <<< "$tuple"
  id=$(docker ps -q --filter 'label=com.docker.compose.project=dendro-stage-lite' \
    --filter "label=com.docker.compose.service=$service")
  test -n "$id"
  actual=$(docker inspect --format '{{.HostConfig.Memory}} {{.HostConfig.MemorySwap}} {{.HostConfig.NanoCpus}} {{.State.OOMKilled}} {{.RestartCount}} {{.HostConfig.CpusetCpus}}' "$id")
  test "$actual" = "$memory $memory $cpu false 0 $DENDRO_LITE_CPUSET"
  read -r peak oom oom_kill < <(docker exec "$id" sh -ec '
    peak=$(cat /sys/fs/cgroup/memory.peak)
    oom=$(awk '\''$1 == "oom" { print $2 }'\'' /sys/fs/cgroup/memory.events)
    kills=$(awk '\''$1 == "oom_kill" { print $2 }'\'' /sys/fs/cgroup/memory.events)
    printf "%s %s %s\n" "$peak" "$oom" "$kills"
  ')
  printf '%s peak %s MiB / %s MiB, oom=%s, oom_kill=%s\n' "$service" "$((peak / 1048576))" "$((memory / 1048576))" "$oom" "$oom_kill"
  ((peak * 100 <= memory * 90 && oom == 0 && oom_kill == 0))
  test -z "$(docker port "$id")"
done
