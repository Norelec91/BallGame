"""Seed simulated players for map stress/visual testing.

Each player is created through the real registration flow (api.services.auth_service.
register_player), so it gets a homeworld (capital planet with starter state + ship) and an
onboarding colony (tutorial-owned planet ~10 minutes away), exactly like a real signup. The
galaxy is unbounded — registration grows fresh nodes/planets as needed, so any count works.

By default the sims stay IN onboarding, which means their capital + colony are HIDDEN from other
players on the map (onboarding visibility rules). For a *visible* full-galaxy stress test pass
`--complete`: each sim then claims its tutorial colony and finishes onboarding, so it owns BOTH
planets and they render on everyone's map.

Usage:
    python tools/simulate_players.py [count] [--complete]   # count default 1000

    python tools/simulate_players.py 5000 --complete        # 5000 players × 2 visible owned planets

Re-running is safe: players whose username already exists are skipped.

WARNING: this writes to the database in your environment (.env / DATABASE_URL). Point it at a
LOCAL/TEST database — never run it against production. Sim users are named sim0000, sim0001, ...
so they can be cleaned up later by that prefix.
"""
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from dotenv import load_dotenv
load_dotenv()

from database import get_db
from models import Planet
from api.services.auth_service import register_player
from game.planets import initialize_claimed_planet
from api.services.onboarding_service import mark_onboarding_step_complete

_args = [a for a in sys.argv[1:] if not a.startswith("-")]
COUNT = int(_args[0]) if _args else 1000
COMPLETE = "--complete" in sys.argv
PASSWORD = "change_me"


def _complete_onboarding(db, player, i):
    """Claim the sim's tutorial colony for itself and finish onboarding, so both the capital and the
    colony are owned and publicly visible on the map (mirrors the real claim path, minus the ship/
    orbit/ball checks). Without this the sim's planets stay hidden behind onboarding visibility."""
    colony = (
        db.query(Planet)
        .filter(Planet.tutorial_owner_id == player.id, Planet.owner_id.is_(None))
        .first()
    )
    if colony is None:
        return
    initialize_claimed_planet(colony, player.id, f"Sim Colony {i:04d}", int(time.time()))
    colony.tutorial_owner_id = None
    mark_onboarding_step_complete(db, player.id, "claim", publish=False)


start = time.time()
created = 0
skipped = 0
for i in range(COUNT):
    username = f"sim{i:04d}"
    planet_name = f"Sim Home {i:04d}"
    try:
        with get_db() as db:
            player, _ = register_player(db, username=username, password=PASSWORD, planet_name=planet_name)
            if COMPLETE:
                _complete_onboarding(db, player, i)
        created += 1
    except Exception as e:  # e.g. username/planet already taken on a re-run
        skipped += 1
        if skipped <= 5:
            print(f"  skip {username}: {e}")
    if (i + 1) % 100 == 0:
        print(f"  {i + 1}/{COUNT}  created={created} skipped={skipped}  ({time.time() - start:.1f}s)")

mode = "complete (visible, 2 owned planets each)" if COMPLETE else "onboarding (capitals hidden)"
print(f"done [{mode}]: created={created} skipped={skipped} in {time.time() - start:.1f}s")
