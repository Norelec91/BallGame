#!/usr/bin/env bash
# Install dependencies and restart the game on this VPS, after CI has rsynced the code into
# $APP_DIR (see .github/workflows/deploy.yml). Also runnable by hand on the box:
#   bash /opt/ballgame/deploy/deploy.sh
#
# One-time server setup (user, venv, systemd unit, sudoers): deploy/setup-vps.sh.
# Schema migrations run on service start (api/main.py), after a pg_dump backup into backups/.
set -euo pipefail

APP_DIR="/opt/ballgame"
SERVICE="ballgame"
REV="${DEPLOY_REV:-unknown}"

cd "$APP_DIR"

echo "==> Installing dependencies"
.venv/bin/pip install --quiet --upgrade pip
.venv/bin/pip install --quiet -r requirements.txt

echo "==> Restarting $SERVICE"
sudo systemctl restart "$SERVICE"

echo "==> Waiting for the API to answer"
port="$(grep -E '^API_PORT=' .env | cut -d= -f2 || true)"
for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:${port:-8000}/health" >/dev/null 2>&1; then
    echo "Deploy OK ($REV)"
    # Remember what is live, so the next deploy can announce the commits since this one
    # (DEPLOY_SHA: full commit id from the workflow; kept out of rsync --delete by rsync-exclude.txt).
    if [ -n "${DEPLOY_SHA:-}" ]; then
      printf '%s\n' "$DEPLOY_SHA" > "$APP_DIR/.deployed_rev"
    fi
    exit 0
  fi
  if ! systemctl is-active --quiet "$SERVICE"; then
    break
  fi
  sleep 2
done

echo "ERROR: $SERVICE did not come up after restart" >&2
journalctl -u "$SERVICE" -n 40 --no-pager >&2 || true
exit 1
