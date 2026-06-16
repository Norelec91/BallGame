"""One-time relax of stored node positions to a guaranteed minimum separation.

The map layout occasionally drops two nodes (near-)coincident so one globe covers another. This tool
seeds from the CURRENT stored positions (space_nodes.x/y; the arm formula as fallback for any NULL),
then pushes apart only the too-close pairs (into the empty inter-arm space) until they are at least
GALAXY_MIN_NODE_DIST apart, and writes the result back. Seeding from the current layout means re-tuning
MIN_DIST is an incremental adjustment that preserves structure. All nodes are kept (none deleted).

Run it AFTER migration 0033 (which adds the x/y columns) and BEFORE tools/rewire_galaxy.py (which then
rebuilds the edges from these stored positions).

Safety:
  - Dry run by default: reports min nearest-neighbour before/after, nodes moved and max displacement.
  - Writes only when ALLOW_DESTRUCTIVE_SCHEMA_REPAIR=1.
  - Deterministic: same seed + iteration order, so re-running reproduces the same positions.

Usage (from repo root):
    python tools/relax_positions.py                          # dry run
    $env:ALLOW_DESTRUCTIVE_SCHEMA_REPAIR='1'; python tools/relax_positions.py   # apply
"""
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from dotenv import load_dotenv
load_dotenv()

from database import get_db
from models import SpaceNode
from game.constants import GALAXY_MIN_NODE_DIST
from repositories.space_nodes import load_node_positions

ITERS = 120  # iteration cap; relaxation stops early once no pair is closer than MIN_DIST


def _min_nn(P, cell):
    """Minimum nearest-neighbour distance over P, via a uniform grid (O(N))."""
    g = {}
    for i, (x, y) in enumerate(P):
        g.setdefault((int(x // cell), int(y // cell)), []).append(i)
    best = float("inf")
    for (cx, cy), bucket in g.items():
        cand = []
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                cand += g.get((cx + dx, cy + dy), [])
        for ii in bucket:
            for jj in cand:
                if jj <= ii:
                    continue
                d = math.hypot(P[ii][0] - P[jj][0], P[ii][1] - P[jj][1])
                if d < best:
                    best = d
    return best


def _relax(P, mind):
    """Push apart every pair closer than mind by half the overlap, iterating on a grid until none
    remain or the cap is hit. Mutates P (list of [x, y])."""
    cell = mind
    for it in range(ITERS):
        g = {}
        for i, (x, y) in enumerate(P):
            g.setdefault((int(x // cell), int(y // cell)), []).append(i)
        moved = 0
        for (cx, cy), bucket in g.items():
            cand = []
            for dx in (-1, 0, 1):
                for dy in (-1, 0, 1):
                    cand += g.get((cx + dx, cy + dy), [])
            for ii in bucket:
                for jj in cand:
                    if jj <= ii:
                        continue
                    ax, ay = P[ii]
                    bx, by = P[jj]
                    dx2, dy2 = ax - bx, ay - by
                    d2 = dx2 * dx2 + dy2 * dy2
                    if d2 <= 1e-9:
                        # exactly coincident: deterministic split along x (lower index left)
                        P[ii][0] = ax - mind * 0.5
                        P[jj][0] = bx + mind * 0.5
                        moved += 1
                    elif d2 < mind * mind:
                        d = math.sqrt(d2)
                        push = (mind - d) / 2.0
                        ux, uy = dx2 / d, dy2 / d
                        P[ii][0] = ax + ux * push
                        P[ii][1] = ay + uy * push
                        P[jj][0] = bx - ux * push
                        P[jj][1] = by - uy * push
                        moved += 1
        if moved == 0:
            return it + 1
    return ITERS


def main():
    apply = os.getenv("ALLOW_DESTRUCTIVE_SCHEMA_REPAIR") == "1"
    mind = GALAXY_MIN_NODE_DIST

    with get_db() as db:
        ids = sorted(r[0] for r in db.query(SpaceNode.id).all())
        if not ids:
            print("no nodes")
            return
        # Seed from the CURRENT stored positions (formula fallback for any NULL), so re-tuning an already
        # placed galaxy is an incremental adjustment that preserves its structure instead of restarting
        # from the clumped formula layout.
        seed = load_node_positions(db, ids)
        P = [[seed[i][0], seed[i][1]] for i in ids]

        before = _min_nn(P, mind)
        iters = _relax(P, mind)
        after = _min_nn(P, mind)
        max_disp = max(math.hypot(P[k][0] - seed[i][0], P[k][1] - seed[i][1]) for k, i in enumerate(ids))

        print(f"nodes={len(ids)}  MIN_DIST={mind}")
        print(f"min NN: before={before:.2f}  after={after:.2f}  (target {mind}, iters used {iters})")
        print(f"max displacement from seed: {max_disp:.1f}")
        if after < mind:
            print(f"NOTE: target not fully reached in {ITERS} iters — raise ITERS or accept after={after:.2f}")

        if not apply:
            print("\nDRY RUN — no changes written. Set ALLOW_DESTRUCTIVE_SCHEMA_REPAIR=1 to apply.")
            return

        db.bulk_update_mappings(
            SpaceNode,
            [{"id": ids[k], "x": P[k][0], "y": P[k][1]} for k in range(len(ids))],
        )
        print("\nAPPLIED: stored space_nodes.x/y for every node. (committed on exit)")


if __name__ == "__main__":
    main()
