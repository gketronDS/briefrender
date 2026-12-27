#!/bin/bash
# Runs on the server, started by systemd. Fetches the app's image and its secret settings, then
# runs the app until it ends. When anything is missing it stops with an error, and systemd tries
# again half a minute later; so an image or a secret that is added later is picked up by itself.
set -euo pipefail

# Written by setup.sh. Holds names and places, no secrets.
# shellcheck source=/dev/null
source /etc/briefrender/settings
export AWS_DEFAULT_REGION="$REGION"

# This folder is in memory and goes away when the app stops. Only root can read it.
secrets_folder=/run/briefrender
export DOCKER_CONFIG="$secrets_folder/docker"
umask 077

image="$(aws ssm get-parameter --name "$IMAGE_PARAMETER" --query Parameter.Value --output text)"
aws ecr get-login-password | docker login --username AWS --password-stdin "${image%%/*}"
# The first time this takes minutes. When it hangs, it is stopped and tried again.
timeout 900 docker pull --quiet "$image"

# The app reads ordinary environment settings, so it does not need to know where they are kept.
settings_file="$secrets_folder/app.env"
: > "$settings_file"
for name in $SECRET_NAMES; do
  value="$(aws secretsmanager get-secret-value --secret-id "$SECRET_PREFIX/$name" --query SecretString --output text)"
  printf '%s=%s\n' "$name" "$value" >> "$settings_file"
done

# --network host: the app answers only on 127.0.0.1 and only to that exact address. That way it is
# reached through Amazon's private tunnel and by nothing else.
exec docker run --rm --init --name briefrender-app \
  --network host \
  --read-only --cap-drop ALL --security-opt no-new-privileges \
  --pids-limit 512 --memory 1500m \
  --env-file "$settings_file" \
  --env NODE_EXTRA_CA_CERTS=/etc/briefrender/database-ca.pem \
  --volume /etc/briefrender/database-ca.pem:/etc/briefrender/database-ca.pem:ro \
  --volume /var/lib/briefrender/videos:/videos \
  --log-driver awslogs --log-opt awslogs-region="$REGION" --log-opt awslogs-group="$LOG_GROUP" \
  "$image" node apps/cli/src/main.ts app /videos --port 4181
