"""Remove the simulated players seeded by tools/simulate_players.py (usernames sim0000, sim0001, …).

What it does (in one transaction):
  1. Reverts every planet owned by — or tutorial-reserved for — a sim back to a plain neutral planet
     (owner_id=NULL, tutorial_owner_id=NULL, is_capital=False) and blanks its node name. This is done
     BEFORE deleting the players on purpose: planets.owner_id is ON DELETE SET NULL (fine), but
     planets.tutorial_owner_id is ON DELETE CASCADE — deleting a sim that still reserves an unclaimed
     colony would otherwise delete it and leave an orphan node (a hidden, planet-less node) in the galaxy.
  2. Deletes the sim players. Their ships, hold/equipped items, notifications, events, DMs, NPC
     relationships and FCM tokens are removed by the existing ON DELETE CASCADE foreign keys.

The galaxy keeps its size: the nodes/edges minted during seeding survive as neutral planets (so the
graph stays valid). It does NOT shrink the galaxy back — for that you'd reset/regenerate it.

Safety (mirrors tools/rewire_galaxy.py):
  - Dry run by default: prints what it would remove, writes nothing.
  - Applies only when ALLOW_DESTRUCTIVE_SCHEMA_REPAIR=1.
  - Matches usernames strictly (^sim[0-9]+$) and real players only (id >= 0), so it can't touch an NPC
    or a real account that merely starts with "sim".

Usage (from repo root):
    python tools/clear_simulated_players.py                                   # dry run
    $env:ALLOW_DESTRUCTIVE_SCHEMA_REPAIR='1'; python tools/clear_simulated_players.py   # apply

WARNING: operates on the database in your environment (.env / DATABASE_URL). Point it at the same
LOCAL/TEST database you seeded — never production.
"""
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from dotenv import load_dotenv
load_dotenv()

from sqlalchemy import or_

from database import get_db
from models import Planet, Player, SpaceNode

_SIM_RE = re.compile(r"^sim[0-9]+$")


def main():
    apply = os.getenv("ALLOW_DESTRUCTIVE_SCHEMA_REPAIR") == "1"

    with get_db() as db:
        # Strict match: real players (id >= 0; NPCs are negative) whose name is exactly sim<digits>.
        sim_ids = [
            pid for (pid, uname) in db.query(Player.id, Player.username)
            .filter(Player.id >= 0, Player.username.like("sim%"))
            .all()
            if _SIM_RE.match(uname or "")
        ]
        if not sim_ids:
            print("no simulated players found (nothing to do)")
            return

        planets = (
            db.query(Planet)
            .filter(or_(Planet.owner_id.in_(sim_ids), Planet.tutorial_owner_id.in_(sim_ids)))
            .all()
        )
        planet_ids = [p.id for p in planets]
        node_ids = [p.node_id for p in planets if p.node_id is not None]

        print(f"simulated players: {len(sim_ids)}")
        print(f"planets to revert to neutral (kept as nodes): {len(planet_ids)}")
        print("cascades: ships, items, notifications, events, DMs, relationships, FCM tokens")
        print("note: the galaxy is NOT shrunk — minted nodes/edges survive as neutral planets.")

        if not apply:
            print("\nDRY RUN — no changes written. Set ALLOW_DESTRUCTIVE_SCHEMA_REPAIR=1 to apply.")
            return

        # 1) Revert sim planets to neutral + blank their node names — BEFORE deleting the players,
        #    so the tutorial_owner_id CASCADE can't delete an unclaimed colony and orphan its node.
        if node_ids:
            db.query(SpaceNode).filter(SpaceNode.id.in_(node_ids)).update(
                {SpaceNode.name: ""}, synchronize_session=False
            )
        if planet_ids:
            db.query(Planet).filter(Planet.id.in_(planet_ids)).update(
                {Planet.owner_id: None, Planet.tutorial_owner_id: None, Planet.is_capital: False},
                synchronize_session=False,
            )

        # 2) Delete the sim players (ships/items/notifications/events/DMs/relationships/FCM cascade).
        deleted = (
            db.query(Player)
            .filter(Player.id.in_(sim_ids))
            .delete(synchronize_session=False)
        )
        print(f"\nAPPLIED: deleted {deleted} sim players, reverted {len(planet_ids)} planets to neutral. (committed on exit)")


if __name__ == "__main__":
    main()
