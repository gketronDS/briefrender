#!/bin/bash
# Runs on the server every night. Amazon Linux stays at the version it was started with unless it
# is told to take the latest, so security updates would otherwise never arrive.
set -euo pipefail

dnf upgrade --assumeyes --releasever=latest

# Old images fill the disk. The one that is running is kept.
docker image prune --all --force

# Exit code 1 means that something that was updated needs a restart, such as the kernel. A broken
# command also ends with 1, and must not restart the server every night. So it is tried first.
dnf needs-restarting --help > /dev/null
restart_check=0
dnf needs-restarting --reboothint || restart_check=$?
if [ "$restart_check" -eq 1 ]; then
  systemctl reboot
fi
