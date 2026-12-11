#!/usr/bin/env bash
set -euo pipefail
umask 077

[[ "${GITHUB_ACTIONS:-}" == true && "${GITHUB_RUN_ID:-}" =~ ^[0-9]+$ &&
   "${DENDRO_LITE_ROOT:-}" == "/tmp/dendro-lite-$GITHUB_RUN_ID" ]] ||
  { printf 'This SSH test is reserved for the GitHub runner.\n' >&2; exit 1; }

scratch=$(mktemp -d)
sshd_state="/root/dendro-lite-ci-$GITHUB_RUN_ID"
client=''
cleanup() {
  if [[ -n "$client" ]]; then kill "$client" 2>/dev/null || true; fi
  if sudo test -s "$sshd_state/pid"; then
    sudo kill "$(sudo cat "$sshd_state/pid")" 2>/dev/null || true
  fi
  sudo rm -rf -- "$sshd_state"
  rm -rf -- "$scratch"
}
trap cleanup EXIT

ssh-keygen -q -t ed25519 -N '' -f "$scratch/client"
ssh-keygen -q -t ed25519 -N '' -f "$scratch/host"
read -r type key _ < "$scratch/host.pub"
printf '[127.0.0.1]:22222 %s %s\n' "$type" "$key" > "$scratch/known_hosts"
sudo install -d -m 700 "$sshd_state"
sudo install -m 600 "$scratch/host" "$sshd_state/host"
sudo install -m 600 "$scratch/client.pub" "$sshd_state/authorized_keys"
sudo install -m 644 "$DENDRO_LITE_ROOT/secrets/tls-cert.pem" "$scratch/tls-cert.pem"
if ! sudo test -d /run/sshd; then sudo install -d -m 755 /run/sshd; fi
cat > "$scratch/sshd_config" <<EOF
ListenAddress 127.0.0.1
Port 22222
HostKey $sshd_state/host
PidFile $sshd_state/pid
AuthorizedKeysFile $sshd_state/authorized_keys
PermitRootLogin prohibit-password
PasswordAuthentication no
KbdInteractiveAuthentication no
AuthenticationMethods publickey
UsePAM yes
AllowUsers root
AllowTcpForwarding local
AllowStreamLocalForwarding local
MaxSessions 0
LogLevel DEBUG1
EOF
sudo /usr/sbin/sshd -E "$sshd_state/server.log" -f "$scratch/sshd_config"
ssh -F /dev/null -N -o BatchMode=yes -o IdentitiesOnly=yes -o ExitOnForwardFailure=yes \
  -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$scratch/known_hosts" \
  -p 22222 -i "$scratch/client" -L "127.0.0.1:4443:$DENDRO_LITE_ROOT/live/runtime/stage.sock" root@127.0.0.1 &
client=$!
if ! curl --retry 8 --retry-connrefused --silent --show-error --fail \
  --cacert "$scratch/tls-cert.pem" "$DENDRO_LITE_ORIGIN/" >/dev/null; then
  sudo tail -n 65 "$sshd_state/server.log"
  sudo ls -ld "$DENDRO_LITE_ROOT/live/runtime/stage.sock"
  sudo curl --silent --show-error --fail \
    --unix-socket "$DENDRO_LITE_ROOT/live/runtime/stage.sock" \
    --cacert "$scratch/tls-cert.pem" "$DENDRO_LITE_ORIGIN/" >/dev/null
  exit 1
fi
kill -0 "$client"
"$@"
