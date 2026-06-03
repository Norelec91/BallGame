#!/usr/bin/env bash
# Deploy the latest origin/main onto this VPS.
#
# Run by CI over SSH (the workflow pipes this file to `bash -s` on the server),
# or manually on the box:  bash /opt/ballgame/deploy/deploy.sh
#
# Assumes:
#   - repo cloned at $APP_DIR, owned by the SSH/deploy user
#   - a virtualenv at $APP_DIR/.venv
#   - a systemd service named $SERVICE
#   - the deploy user may restart the service via passwordless sudo, e.g. in sudoers
#     (use the path from `command -v systemctl`, usually /usr/bin/systemctl):
#       ballgame ALL=(root) NOPASSWD: /usr/bin/systemctl restart ballgame
#     (is-active below is read-only and needs no sudo)
set -euo pipefail

APP_DIR="/opt/ballgame"
SERVICE="ballgame"

cd "$APP_DIR"

echo "==> Fetching latest main"
git fetch --prune origin main
# Deploy mirror: match origin/main exactly. This resets tracked files only;
# untracked files such as .env are left untouched.
git reset --hard origin/main

echo "==> Installing dependencies"
.venv/bin/pip install --quiet --upgrade pip
.venv/bin/pip install --quiet -r requirements.txt

echo "==> Restarting $SERVICE"
sudo systemctl restart "$SERVICE"

echo "==> Verifying service is active"
sleep 2
if systemctl is-active --quiet "$SERVICE"; then
  echo "Deploy OK ($(git rev-parse --short HEAD))"
else
  echo "ERROR: $SERVICE is not active after restart" >&2
  exit 1
fi
