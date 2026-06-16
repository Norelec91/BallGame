"""Apply schema migrations to the configured database.

Forward-only, idempotent migrations live in migrations.py and run automatically at startup;
this tool applies them to an existing database without a restart (e.g. after deploying a schema
change). Dry run by default: it lists applied and pending migrations and writes nothing. Pass
--apply (or set APPLY_MIGRATIONS=1) to run the pending ones.

Usage (from repo root):
    python tools/migrate.py            # dry run: show applied / pending
    python tools/migrate.py --apply    # apply pending migrations
"""
import os
import sys

# Allow running as a plain script (`python tools/migrate.py`) from the repo root.
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

# Load DB credentials from .env (mirrors tools/rewire_galaxy.py / relax_positions.py); without this the
# DB_* settings fall back to the defaults in database.py (postgres/password) and auth fails.
from dotenv import load_dotenv
load_dotenv()

from database import create_tables, get_db
from migrations import MIGRATIONS, applied_ids, run_migrations


def main():
    apply = "--apply" in sys.argv or os.getenv("APPLY_MIGRATIONS") == "1"

    # create_all() first so brand-new tables exist; migrations only handle changes it can't make.
    create_tables()

    with get_db() as db:
        done = applied_ids(db)

    print(f"migrations defined: {len(MIGRATIONS)} | applied: {len(done)}")
    for mid, description, _ in MIGRATIONS:
        mark = "applied" if mid in done else "PENDING"
        print(f"  [{mark}] {mid} — {description}")

    pending = [m for m in MIGRATIONS if m[0] not in done]
    if not pending:
        print("\nNothing to apply.")
        return
    if not apply:
        print(f"\nDRY RUN — {len(pending)} pending. Pass --apply (or APPLY_MIGRATIONS=1) to run them.")
        return

    applied = run_migrations()
    print(f"\nAPPLIED {applied} migration(s).")


if __name__ == "__main__":
    main()
