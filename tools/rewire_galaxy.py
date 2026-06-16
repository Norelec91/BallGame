"""One-time galaxy re-wire: rebuild every edge to follow the phyllotaxis-disk map.

The historical galaxy wired nodes by cluster (cheap intra-cluster edges, a star bridge per
cluster). This rebuilds the WHOLE edge set so each node links to its nearest neighbors IN SPACE
on the phyllotaxis disk (game/galaxy_layout.py), with weights proportional to the drawn distance
— so the map a player sees matches the travel graph. A minimum spanning tree over the positions
guarantees the graph is fully connected, on top of the per-node spatial-neighbor links.

Safety:
  - Dry run by default: prints what it would do and verifies connectivity in memory.
  - Applies changes only when ALLOW_DESTRUCTIVE_SCHEMA_REPAIR=1 (it deletes every
    NodeConnection row, re-inserts the new ones, and snaps in-flight ships to their node).
  - Refuses to commit if the rebuilt graph is not fully connected.
  - Deterministic: re-running rebuilds the same edges and weights.

Usage (from repo root):
    python tools/rewire_galaxy.py                         # dry run
    $env:ALLOW_DESTRUCTIVE_SCHEMA_REPAIR='1'; python tools/rewire_galaxy.py   # apply
"""
import os
import statistics
import sys

# Allow running as a plain script (`python tools/rewire_galaxy.py`) from the repo root.
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

# Load DB credentials from .env (mirrors tools/simulate_players.py); without this the script
# falls back to the libpq defaults (user "postgres", localhost) and auth fails.
from dotenv import load_dotenv
load_dotenv()

from database import get_db
from models import NodeConnection, Ship, SpaceNode
# Edge building / connectivity / apply are shared with migration 0035 (game/galaxy_generation), so the
# tool and the auto-migration produce the identical graph.
from game.galaxy_generation import apply_galaxy_edges, build_galaxy_edges, galaxy_graph_connected


def main():
    apply = os.getenv("ALLOW_DESTRUCTIVE_SCHEMA_REPAIR") == "1"

    with get_db() as db:
        node_ids = [r[0] for r in db.query(SpaceNode.id).all()]
        node_set = set(node_ids)
        existing_count = db.query(NodeConnection).count()

        new_edges = build_galaxy_edges(db, node_ids)
        connected = galaxy_graph_connected(node_set, new_edges)

        weights = [w for _, _, w in new_edges]
        traveling = db.query(Ship).filter(Ship.arrival_epoch_seconds != 0).count()
        print(f"nodes={len(node_ids)}")
        print(f"existing edges (drop all): {existing_count}")
        print(f"new edges: {len(new_edges)} | weight min={min(weights)} "
              f"median={statistics.median(weights):.0f} max={max(weights)}")
        print(f"in-flight ships to snap: {traveling}")
        print(f"resulting graph connected: {connected}")

        if not connected:
            raise RuntimeError("rebuilt graph is not fully connected — aborting (rolled back)")

        if not apply:
            print("\nDRY RUN — no changes written. Set ALLOW_DESTRUCTIVE_SCHEMA_REPAIR=1 to apply.")
            return  # only reads were issued; the empty commit on exit is a no-op

        snapped = apply_galaxy_edges(db, new_edges)
        print(f"\nAPPLIED: edges rebuilt, {snapped} ships snapped. (committed on exit)")


if __name__ == "__main__":
    main()
