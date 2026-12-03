#!/usr/bin/env bash
# One-time (idempotent) server setup for the GitHub Actions deploy. Run as root on the VPS:
#   sudo bash setup-vps.sh "<deploy public key, e.g. ssh-ed25519 AAAA... ballgame-deploy>"
#
# Creates:
#   - system user `ballgame` (home /opt/ballgame) that CI logs in as, with the deploy key
#   - /opt/ballgame/.venv and a .env (DB password + JWT secret generated once, never overwritten)
#   - systemd unit `ballgame` (uvicorn on 127.0.0.1:$API_PORT via main.py)
#   - sudoers rule so the deploy user may restart only that unit
# Expects PostgreSQL on this host with a `ballgame` database, and a reverse proxy (Caddy) in front
# of 127.0.0.1:8000. The deploy itself (code upload + restart) is .github/workflows/deploy.yml.
set -euo pipefail

APP_DIR="/opt/ballgame"
APP_USER="ballgame"
DB_NAME="ballgame"
DB_USER="ballgame"
API_PORT="8000"
PUBKEY="${1:?usage: setup-vps.sh \"<deploy public key>\"}"

DEBIAN_FRONTEND=noninteractive apt-get install -y -qq python3-venv rsync curl postgresql-client >/dev/null

if ! id "$APP_USER" >/dev/null 2>&1; then
  useradd --system --create-home --home-dir "$APP_DIR" --shell /bin/bash "$APP_USER"
fi
usermod -aG systemd-journal "$APP_USER"   # deploy.sh prints the unit's journal on failure
install -d -o "$APP_USER" -g "$APP_USER" -m 755 "$APP_DIR"
install -d -o "$APP_USER" -g "$APP_USER" -m 700 "$APP_DIR/.ssh" "$APP_DIR/backups"
printf '%s\n' "$PUBKEY" > "$APP_DIR/.ssh/authorized_keys"
chown "$APP_USER:$APP_USER" "$APP_DIR/.ssh/authorized_keys"
chmod 600 "$APP_DIR/.ssh/authorized_keys"

if [ ! -x "$APP_DIR/.venv/bin/python" ]; then
  sudo -u "$APP_USER" python3 -m venv "$APP_DIR/.venv"
fi

# Database role password + JWT secret: generated on first run only.
if [ ! -f "$APP_DIR/.env" ]; then
  DB_PASSWORD="$(openssl rand -hex 24)"
  JWT_SECRET="$(openssl rand -hex 32)"
  sudo -u postgres psql -q -v ON_ERROR_STOP=1 \
    -c "DO \$\$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '$DB_USER') THEN CREATE ROLE $DB_USER LOGIN; END IF; END \$\$;" \
    -c "ALTER ROLE $DB_USER WITH LOGIN PASSWORD '$DB_PASSWORD';"
  if ! sudo -u postgres psql -Atc "SELECT 1 FROM pg_database WHERE datname = '$DB_NAME'" | grep -q 1; then
    sudo -u postgres createdb -O "$DB_USER" "$DB_NAME"
  fi
  umask 077
  cat > "$APP_DIR/.env" <<EOF
DB_HOST=127.0.0.1
DB_PORT=5432
DB_NAME=$DB_NAME
DB_USER=$DB_USER
DB_PASSWORD=$DB_PASSWORD
API_HOST=127.0.0.1
API_PORT=$API_PORT
JWT_SECRET_KEY=$JWT_SECRET
JWT_ALGORITHM=HS256
JWT_EXPIRE_HOURS=720
FIREBASE_SERVICE_ACCOUNT_JSON=
TELEGRAM_BOT_TOKEN=
TELEGRAM_ANNOUNCE_CHAT_ID=
EOF
  chown "$APP_USER:$APP_USER" "$APP_DIR/.env"
  chmod 600 "$APP_DIR/.env"
fi

cat > /etc/systemd/system/ballgame.service <<EOF
[Unit]
Description=Ball Game API
After=network-online.target postgresql.service
Wants=network-online.target

[Service]
User=$APP_USER
Group=$APP_USER
WorkingDirectory=$APP_DIR
ExecStart=$APP_DIR/.venv/bin/python main.py
Restart=always
RestartSec=3
TimeoutStopSec=20
NoNewPrivileges=true
ProtectSystem=full
PrivateTmp=true

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable ballgame >/dev/null

SYSTEMCTL="$(command -v systemctl)"
echo "$APP_USER ALL=(root) NOPASSWD: $SYSTEMCTL restart ballgame" > /etc/sudoers.d/ballgame-deploy
chmod 440 /etc/sudoers.d/ballgame-deploy
visudo -cf /etc/sudoers.d/ballgame-deploy >/dev/null

echo "setup-vps: done (start happens on the first deploy)"
