"""Grant a hostile NPC player its initial planets (and garrison them).

An NPC player (game/npc_players.py) only defends and raids planets it already owns; the startup path
(ensure_npc_players) mints the NPC, grants it its configured initial_planets when it owns none, and
garrisons whatever it holds — but never hands it more worlds after that. This one-off tool claims an
extra batch of unclaimed neutral worlds for an NPC, names them "<PREFIX>-<n>" (the reserved core
namespace), and seeds their defenders.

Safety:
  - Dry run by default: prints what it would do and changes nothing.
  - Applies changes only when ALLOW_DESTRUCTIVE_SCHEMA_REPAIR=1.
  - Idempotent enough to re-run: it only ever *adds* planets up to the requested count for the
    NPC; it never takes worlds from players.

Usage (from repo root):
    python tools/seed_npc_player.py <npc_key> [--count N]                       # dry run
    $env:ALLOW_DESTRUCTIVE_SCHEMA_REPAIR='1'; python tools/seed_npc_player.py <npc_key> --count 8
"""
import argparse
import os
import sys
import time

# Allow running as a plain script (`python tools/seed_npc_player.py`) from the repo root.
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from database import get_db
from game.npc_players import NPC_PLAYERS, npc_player_by_key
from game.galaxy_generation import (
    _seed_npc_defenders,
    ensure_npc_player,
    npc_player_row,
    seed_npc_planets,
)
from models import Planet


def main() -> None:
    parser = argparse.ArgumentParser(description="Grant an NPC player its initial planets.")
    parser.add_argument("npc_key", help=f"one of: {', '.join(n.key for n in NPC_PLAYERS)}")
    parser.add_argument("--count", type=int, default=5, help="how many planets to grant (default 5)")
    args = parser.parse_args()

    npc_player = npc_player_by_key(args.npc_key)
    if npc_player is None:
        parser.error(f"unknown NPC {args.npc_key!r}; known: {', '.join(n.key for n in NPC_PLAYERS)}")
    if args.count < 1:
        parser.error("--count must be >= 1")

    apply = os.getenv("ALLOW_DESTRUCTIVE_SCHEMA_REPAIR") == "1"
    now = int(time.time())

    with get_db() as db:
        npc = npc_player_row(db, npc_player)
        owned = db.query(Planet).filter(Planet.owner_id == npc.id).count() if npc else 0
        free = db.query(Planet).filter(
            Planet.owner_id.is_(None), Planet.tutorial_owner_id.is_(None)
        ).count()
        print(f"NPC {npc_player.key!r} ({npc_player.username}): Player row "
              f"{'exists' if npc else 'will be created'}, currently owns {owned} planet(s).")
        print(f"Would claim {args.count} unclaimed planet(s) (currently {free} free; "
              f"more are minted on demand if needed) and garrison them.")

        if not apply:
            db.rollback()
            print("\nDry run — set ALLOW_DESTRUCTIVE_SCHEMA_REPAIR=1 to apply.")
            return

        # Mint the NPC if missing (also grants its initial_planets when it owns none, and garrisons
        # anything it already holds), then claim the requested extra worlds.
        npc = ensure_npc_player(db, npc_player)
        claimed = seed_npc_planets(db, npc_player, npc, args.count, now)
        seeded = _seed_npc_defenders(db, npc_player, npc, now)
        print(f"\nApplied: claimed {claimed} planet(s) for {npc_player.username}, seeded {seeded} defender(s).")


if __name__ == "__main__":
    main()
