"""Rotate JWT_SECRET_KEY in the .env file, invalidating every existing JWT.

API tokens are stateless and carry the player id as their subject (api/services/auth_service.py),
so after a player-id change (e.g. migration 0020 shifting ids) any token that survives would resolve
to the WRONG account. There is no server-side token store to revoke, so the way to force a clean
re-login for everyone is to rotate the signing secret: every old token then fails signature
verification (401 -> the client auto-logs out), and the next login issues a token with the correct
current id.

This is NOT a database migration: the secret lives in .env, not the database, and migrations run on
every startup — rotating there would log everyone out on each deploy.

Dry run by default: it shows the planned change and writes nothing. Pass --apply to write the new
secret. The app reads JWT_SECRET_KEY once at import, so restart the service afterwards
(e.g. systemctl restart ballgame).

Usage (from repo root):
    python tools/rotate_jwt_secret.py            # dry run: show old -> new (masked)
    python tools/rotate_jwt_secret.py --apply    # write the new secret to .env
"""
import argparse
import os
import re
import secrets
import sys
from pathlib import Path

# Allow running as a plain script (`python tools/rotate_jwt_secret.py`) from the repo root.
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

KEY = "JWT_SECRET_KEY"
DEFAULT_ENV = Path(__file__).resolve().parents[1] / ".env"


def _mask(value: str) -> str:
    """Show only a short prefix so the secret is never printed in full to a terminal or log."""
    return (value[:8] + "...") if value else "(empty/unset)"


def main() -> None:
    parser = argparse.ArgumentParser(description="Rotate JWT_SECRET_KEY in .env (forces all users to re-login).")
    parser.add_argument("--apply", action="store_true", help="write the new secret (default: dry run)")
    parser.add_argument("--env", default=str(DEFAULT_ENV), help=f"path to the .env file (default: {DEFAULT_ENV})")
    args = parser.parse_args()

    env_path = Path(args.env)
    if not env_path.exists():
        raise SystemExit(f"env file not found: {env_path}")

    text = env_path.read_text()
    match = re.search(rf"(?m)^{KEY}=(.*)$", text)
    old = match.group(1).strip() if match else ""
    new = secrets.token_hex(32)
    line = f"{KEY}={new}"
    new_text, replaced = re.subn(rf"(?m)^{KEY}=.*$", line, text)
    if replaced == 0:
        new_text = text.rstrip("\n") + "\n" + line + "\n"

    action = f"{replaced} line(s) replaced" if replaced else "appended (no existing line)"
    print(f"{env_path}")
    print(f"{KEY}: {_mask(old)} -> {_mask(new)}  ({action})")
    if not args.apply:
        print("\nDRY RUN — nothing written. Re-run with --apply to rotate.")
        return
    env_path.write_text(new_text)
    print(f"\nWROTE {env_path}. Restart the service so it reloads the new secret (e.g. systemctl restart ballgame).")
    print("Every existing token is now invalid; users re-login once and land on the correct account.")


if __name__ == "__main__":
    main()
