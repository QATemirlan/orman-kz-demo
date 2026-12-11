#!/usr/bin/env bash
set -u

cat /etc/os-release
uname -r
nproc
free -h
df -hT / /var
swapon --show
ss -lntup

for service in ssh.service ssh.socket ufw.service fail2ban.service nginx.service docker.service; do
    printf '\n%s\n' "$service"
    systemctl is-enabled "$service"
    systemctl is-active "$service"
done

if command -v sshd >/dev/null; then
    sshd -T | awk '$1 ~ /^(port|listenaddress|permitrootlogin|passwordauthentication|kbdinteractiveauthentication|pubkeyauthentication|allowusers|allowgroups|authenticationmethods)$/'
fi
if command -v ufw >/dev/null; then
    ufw status verbose
fi
if command -v docker >/dev/null; then
    docker --version
    docker compose version
    docker ps --format 'table {{.Names}}\t{{.Image}}\t{{.Ports}}'
fi
if [[ -f /var/run/reboot-required ]]; then
    printf '\nA reboot is pending.\n'
fi
