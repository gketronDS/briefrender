#!/bin/bash
# Runs once, when the server is made. Terraform writes the values it uses above it, such as
# REGION; see main.tf.
set -euo pipefail

# There is no second chance, so a hiccup in the network must not end the setup.
try_for_ten_minutes() {
  for _ in {1..40}; do
    "$@" && return
    sleep 15
  done
  return 1
}

try_for_ten_minutes dnf install --assumeyes docker dnf-plugins-core
systemctl enable --now docker

install --directory --mode 0755 /etc/briefrender
# 1000 is the user that the app has inside its container.
install --directory --owner 1000 --group 1000 --mode 0750 /var/lib/briefrender/videos

cat > /etc/briefrender/settings <<SETTINGS
REGION="$REGION"
IMAGE_PARAMETER="$IMAGE_PARAMETER"
SECRET_PREFIX="$SECRET_PREFIX"
SECRET_NAMES="$SECRET_NAMES"
LOG_GROUP="$LOG_GROUP"
SETTINGS

# With this file the app can check that it is really talking to our database.
try_for_ten_minutes curl --fail --silent --show-error \
  --output /etc/briefrender/database-ca.pem \
  "https://truststore.pki.rds.amazonaws.com/$REGION/$REGION-bundle.pem"
chmod 0644 /etc/briefrender/database-ca.pem

base64 --decode <<< "$START_APP_BASE64" > /usr/local/bin/briefrender-start
base64 --decode <<< "$UPDATE_SYSTEM_BASE64" > /usr/local/bin/briefrender-update
chmod 0755 /usr/local/bin/briefrender-start /usr/local/bin/briefrender-update

cat > /etc/systemd/system/briefrender.service <<'UNIT'
[Unit]
Description=Briefrender
Requires=docker.service
After=docker.service network-online.target
Wants=network-online.target
# Never give up trying.
StartLimitIntervalSec=0

[Service]
RuntimeDirectory=briefrender
RuntimeDirectoryMode=0700
ExecStartPre=-/usr/bin/docker rm --force briefrender-app
ExecStart=/usr/local/bin/briefrender-start
ExecStop=-/usr/bin/docker stop --time 60 briefrender-app
TimeoutStopSec=90
Restart=always
RestartSec=30

[Install]
WantedBy=multi-user.target
UNIT

cat > /etc/systemd/system/briefrender-update.service <<'UNIT'
[Unit]
Description=Nightly system updates

[Service]
Type=oneshot
ExecStart=/usr/local/bin/briefrender-update
UNIT

cat > /etc/systemd/system/briefrender-update.timer <<'UNIT'
[Unit]
Description=Nightly system updates

[Timer]
# UTC. Night in California.
OnCalendar=*-*-* 10:00
Persistent=true

[Install]
WantedBy=timers.target
UNIT

systemctl daemon-reload
systemctl enable --now briefrender.service briefrender-update.timer
