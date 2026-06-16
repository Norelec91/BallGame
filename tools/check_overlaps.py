"""Check node spacing / overlaps in the galaxy (read-only diagnostic).

Reports the nearest-neighbour distance distribution over the stored node positions
(space_nodes.x/y), how many nodes sit closer than GALAXY_MIN_NODE_DIST, the radial
breakdown (centre vs rim — overlaps from a saturated growth frontier show up at the
outer deciles), the worst pairs, and graph connectivity. Reads only; writes nothing.

Usage (from repo root):
    python tools/check_overlaps.py            # threshold = GALAXY_MIN_NODE_DIST
    python tools/check_overlaps.py 40         # override the threshold
"""
import math
import os
import sys
from collections import defaultdict, deque

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from dotenv import load_dotenv
load_dotenv()

from database import get_db
from models import SpaceNode, NodeConnection
from game.constants import GALAXY_MIN_NODE_DIST


def _nearest_neighbours(rows, cell):
    """nn[i] = distance from rows[i] to its nearest other node, and the nearest's index.
    Grid-bucketed (cell >= the threshold), checking the 3x3 cell neighbourhood — so any
    neighbour within ~cell is found exactly (overlap counts below the threshold are exact)."""
    grid = defaultdict(list)
    for idx, (_i, x, y) in enumerate(rows):
        grid[(int(x // cell), int(y // cell))].append(idx)
    nn = [math.inf] * len(rows)
    near = [None] * len(rows)
    for (cx, cy), bucket in grid.items():
        cand = []
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                cand += grid.get((cx + dx, cy + dy), [])
        for ii in bucket:
            xi, yi = rows[ii][1], rows[ii][2]
            best, bj = math.inf, None
            for jj in cand:
                if jj == ii:
                    continue
                d = (xi - rows[jj][1]) ** 2 + (yi - rows[jj][2]) ** 2
                if d < best:
                    best, bj = d, jj
            nn[ii] = math.sqrt(best) if best < math.inf else math.inf
            near[ii] = bj
    return nn, near


def main():
    md = float(sys.argv[1]) if len(sys.argv) > 1 else GALAXY_MIN_NODE_DIST

    with get_db() as db:
        total_nodes = db.query(SpaceNode.id).count()
        rows = [(i, x, y) for i, x, y in db.query(SpaceNode.id, SpaceNode.x, SpaceNode.y).all() if x is not None]
        all_ids = [r[0] for r in db.query(SpaceNode.id).all()]
        edges = db.query(NodeConnection.node_a_id, NodeConnection.node_b_id).all()

    if not rows:
        print("no positioned nodes (space_nodes.x/y all NULL?)")
        return

    n = len(rows)
    maxr = max(math.hypot(x, y) for _i, x, y in rows) or 1.0
    nn, near = _nearest_neighbours(rows, cell=2.0 * md)

    finite = sorted(v for v in nn if v < math.inf)
    pct = lambda q: finite[min(len(finite) - 1, int(q * len(finite)))]
    under = sum(1 for v in nn if v < md - 1e-6)

    print(f"nodes: {n}  (NULL positions: {total_nodes - n})  edges: {len(edges)}  Rmax: {maxr:.0f}  MIN_DIST: {md}")
    print(f"nearest-neighbour:  min {finite[0]:.2f}  p1 {pct(.01):.1f}  p5 {pct(.05):.1f}  "
          f"p25 {pct(.25):.1f}  median {pct(.5):.1f}")
    print(f"nodes under MIN_DIST: {under}  ({100 * under / n:.2f}%)")

    # Radial breakdown — overlaps from a saturated frontier concentrate in the outer deciles.
    bins = defaultdict(lambda: [0, 0])
    for ii in range(n):
        dec = min(9, int(10 * math.hypot(rows[ii][1], rows[ii][2]) / maxr))
        bins[dec][0] += 1
        if nn[ii] < md - 1e-6:
            bins[dec][1] += 1
    print("radial (decile of Rmax):   total   under   %under")
    for d in range(10):
        t, u = bins[d]
        if t:
            print(f"  {d * 10:3d}-{d * 10 + 10:3d}%   {t:6d}  {u:6d}   {100 * u / t:4.0f}%")

    worst = sorted(
        ((nn[ii], rows[ii][0], rows[near[ii]][0]) for ii in range(n) if near[ii] is not None and nn[ii] < md - 1e-6),
        key=lambda t: t[0],
    )[:10]
    if worst:
        print("worst pairs (node <-> nearest : dist):")
        for d, a, b in worst:
            print(f"  {a} <-> {b} : {d:.1f}")

    # Connectivity over the full node set.
    adj = defaultdict(list)
    for a, b in edges:
        adj[a].append(b)
        adj[b].append(a)
    if all_ids:
        seen = {all_ids[0]}
        q = deque([all_ids[0]])
        while q:
            u = q.popleft()
            for v in adj[u]:
                if v not in seen:
                    seen.add(v)
                    q.append(v)
        isolated = sum(1 for i in all_ids if i not in adj)
        print(f"connected: {len(seen) == len(all_ids)}  (reachable {len(seen)}/{len(all_ids)})  isolated: {isolated}")


if __name__ == "__main__":
    main()
