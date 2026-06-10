"""Reset the dev database: drop, recreate, and seed an empty galaxy.

There is no migration framework (schema = the ORM models), so the clean way to apply a
schema/generation change in dev is to recreate the database. This mirrors the startup
sequence in api/main.py: create_tables -> ensure_doronzo_empire -> ensure_free_planet_buffer.

Usage:
    python tools/reset_db.py
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from dotenv import load_dotenv
load_dotenv()

from sqlalchemy import create_engine, text

from database import DB_NAME, _server_url, create_tables
from game.galaxy_generation import ensure_doronzo_empire, ensure_free_planet_buffer

srv = create_engine(_server_url(), isolation_level="AUTOCOMMIT", pool_pre_ping=True)
with srv.connect() as con:
    con.execute(
        text(
            "SELECT pg_terminate_backend(pid) FROM pg_stat_activity "
            "WHERE datname = :name AND pid <> pg_backend_pid()"
        ),
        {"name": DB_NAME},
    )
    con.execute(text(f'DROP DATABASE IF EXISTS "{DB_NAME}"'))
    con.execute(text(f'CREATE DATABASE "{DB_NAME}"'))
srv.dispose()
print(f"dropped & recreated database {DB_NAME!r}")

create_tables()
# Doronzo planets are no longer seeded; this only mints the NPC. Then top up the unclaimed pool to
# PLANETS_PER_PLAYER per player (floor of PLANETS_PER_PLAYER on an empty galaxy).
ensure_doronzo_empire()
ensure_free_planet_buffer()
print("schema created + galaxy seeded")
