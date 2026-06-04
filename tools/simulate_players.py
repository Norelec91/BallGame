"""Seed simulated players for map stress/visual testing.

Each player is created through the real registration flow (api.services.auth_service.
register_player), so it gets a homeworld (capital planet with starter state + ship) and an
onboarding colony (tutorial-owned planet ~10 minutes away), exactly like a real signup.

Usage:
    python tools/simulate_players.py [count]   # default 1000

Re-running is safe: players whose username already exists are skipped.
"""
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from dotenv import load_dotenv
load_dotenv()

from database import get_db
from api.services.auth_service import register_player

COUNT = int(sys.argv[1]) if len(sys.argv) > 1 else 1000
PASSWORD = "change_me"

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
