"""Seed simulated players for map stress/visual testing.

Each player is created through the real registration flow (api.services.auth_service.
register_player), so it gets a homeworld (capital planet with starter state + ship), exactly like a
real signup. The galaxy is unbounded — registration grows fresh nodes/planets as needed, so any
count works. Every sim owns a capital that renders on everyone's map.

Usage:
    python tools/simulate_players.py [count]   # count default 1000

Re-running is safe: players whose username already exists are skipped.

WARNING: this writes to the database in your environment (.env / DATABASE_URL). Point it at a
LOCAL/TEST database — never run it against production. Sim users are named sim0000, sim0001, ...
so they can be cleaned up later by that prefix.
"""
import os
import secrets
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from dotenv import load_dotenv
load_dotenv()

from database import get_db
from api.services.auth_service import register_player

_args = [a for a in sys.argv[1:] if not a.startswith("-")]
COUNT = int(_args[0]) if _args else 1000
# Sims are never logged into; a random password (unless SIMULATE_PASSWORD is set) keeps them unguessable.
PASSWORD = os.getenv("SIMULATE_PASSWORD") or secrets.token_urlsafe(16)


start = time.time()
created = 0
skipped = 0
for i in range(COUNT):
    username = f"sim{i:04d}"
    planet_name = f"Sim Home {i:04d}"
    try:
        with get_db() as db:
            register_player(db, username=username, password=PASSWORD, planet_name=planet_name)
        created += 1
    except Exception as e:  # e.g. username/planet already taken on a re-run
        skipped += 1
        if skipped <= 5:
            print(f"  skip {username}: {e}")
    if (i + 1) % 100 == 0:
        print(f"  {i + 1}/{COUNT}  created={created} skipped={skipped}  ({time.time() - start:.1f}s)")

print(f"done: created={created} skipped={skipped} in {time.time() - start:.1f}s")
