"""Grant a hostile faction its initial planets (and garrison them).

A faction (game/factions.py) only defends and raids planets it already owns; the startup path
(ensure_factions) mints the NPC and garrisons whatever it holds, but never hands it new worlds. The
Doronzo Empire's planets predate this and live in the database already. A *newly added* faction
starts with zero planets, so this one-off tool claims a batch of unclaimed neutral worlds for it,
names them "<PREFIX>-<n>" (the reserved core namespace), and seeds their defenders.

Safety:
  - Dry run by default: prints what it would do and changes nothing.
  - Applies changes only when ALLOW_DESTRUCTIVE_SCHEMA_REPAIR=1.
  - Idempotent enough to re-run: it only ever *adds* planets up to the requested count for the
    faction; it never takes worlds from players.

Usage (from repo root):
    python tools/seed_faction.py <faction_key> [--count N]                       # dry run
    $env:ALLOW_DESTRUCTIVE_SCHEMA_REPAIR='1'; python tools/seed_faction.py <faction_key> --count 8
"""
import argparse
import os
import sys
import time

# Allow running as a plain script (`python tools/seed_faction.py`) from the repo root.
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from database import get_db
from game.factions import FACTIONS, faction_by_key, planet_name
from game.galaxy_generation import (
    _seed_faction_defenders,
    ensure_faction,
    ensure_planets_available,
    faction_npc,
    pick_unassigned_planet,
)
from game.planets import init_planet_timestamps
from models import Planet, SpaceNode


def main() -> None:
    parser = argparse.ArgumentParser(description="Grant a faction its initial planets.")
    parser.add_argument("faction_key", help=f"one of: {', '.join(f.key for f in FACTIONS)}")
    parser.add_argument("--count", type=int, default=5, help="how many planets to grant (default 5)")
    args = parser.parse_args()

    faction = faction_by_key(args.faction_key)
    if faction is None:
        parser.error(f"unknown faction {args.faction_key!r}; known: {', '.join(f.key for f in FACTIONS)}")
    if args.count < 1:
        parser.error("--count must be >= 1")

    apply = os.getenv("ALLOW_DESTRUCTIVE_SCHEMA_REPAIR") == "1"
    now = int(time.time())

    with get_db() as db:
        npc = faction_npc(db, faction)
        owned = db.query(Planet).filter(Planet.owner_id == npc.id).count() if npc else 0
        free = db.query(Planet).filter(
            Planet.owner_id.is_(None), Planet.tutorial_owner_id.is_(None)
        ).count()
        print(f"Faction {faction.key!r} ({faction.username}): NPC "
              f"{'exists' if npc else 'will be created'}, currently owns {owned} planet(s).")
        print(f"Would claim {args.count} unclaimed planet(s) (currently {free} free; "
              f"more are minted on demand if needed) and garrison them.")

        if not apply:
            db.rollback()
            print("\nDry run — set ALLOW_DESTRUCTIVE_SCHEMA_REPAIR=1 to apply.")
            return

        # Mint the NPC if missing (also garrisons anything it already holds).
        npc = ensure_faction(db, faction)
        # Make sure enough unclaimed planets exist to hand out, then claim them.
        ensure_planets_available(db, args.count)
        claimed = 0
        for _ in range(args.count):
            planet = pick_unassigned_planet(db)  # locked, or None if the pool ran dry
            if planet is None:
                break
            planet.owner_id = npc.id
            planet.is_capital = False
            init_planet_timestamps(planet, now)
            node = db.get(SpaceNode, planet.node_id)
            if node is not None:
                # Core-planet name is a pure function of the node id (no running counter needed).
                node.name = planet_name(faction, planet.node_id)
            claimed += 1
        db.flush()
        seeded = _seed_faction_defenders(db, faction, npc, now)
        print(f"\nApplied: claimed {claimed} planet(s) for {faction.username}, seeded {seeded} defender(s).")


if __name__ == "__main__":
    main()
