#!/bin/bash
# Runs on the server every night. Amazon Linux stays at the version it was started with unless it
# is told to take the latest, so security updates would otherwise never arrive.
set -euo pipefail

dnf upgrade --assumeyes --releasever=latest

# Old images fill the disk. The one that is running is kept.
docker image prune --all --force

# Says with exit code 1 that something that was updated needs a restart, such as the kernel.
if ! dnf needs-restarting --reboothint; then
  systemctl reboot
fi
