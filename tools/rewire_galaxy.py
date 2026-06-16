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
import heapq
import os
import statistics
import sys
from collections import defaultdict, deque

# Allow running as a plain script (`python tools/rewire_galaxy.py`) from the repo root.
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

# Load DB credentials from .env (mirrors tools/simulate_players.py); without this the script
# falls back to the libpq defaults (user "postgres", localhost) and auth fails.
from dotenv import load_dotenv
load_dotenv()

from database import get_db
from models import NodeConnection, Ship, SpaceNode
from game.galaxy_layout import _hash01, edge_weight
from game.constants import BRIDGE_NEIGHBORS_MAX, BRIDGE_NEIGHBORS_MIN
from repositories.space_nodes import load_node_positions


def _deterministic_k(node_id: int) -> int:
    """Reproducible link count in [MIN, MAX] for a node (so re-runs rebuild the same graph)."""
    span = BRIDGE_NEIGHBORS_MAX - BRIDGE_NEIGHBORS_MIN + 1
    return BRIDGE_NEIGHBORS_MIN + int(_hash01(node_id * 2 + 3) * span)


def _d2(pa, pb):
    dx = pa[0] - pb[0]; dy = pa[1] - pb[1]
    return dx * dx + dy * dy


def _mst_pairs(pos, ids):
    """Prim's MST over the node positions, so the rebuilt graph is guaranteed connected."""
    if len(ids) < 2:
        return []
    root = ids[0]
    best = {i: _d2(pos[i], pos[root]) for i in ids if i != root}
    bestfrom = {i: root for i in best}
    pairs = []
    while best:
        u = min(best, key=best.get)
        pairs.append((bestfrom[u], u))
        del best[u]
        pu = pos[u]
        for v in best:
            d = _d2(pos[v], pu)
            if d < best[v]:
                best[v] = d; bestfrom[v] = u
    return pairs


def _build_edges(db, node_ids):
    """Edge set (sorted id pairs) following the stored map positions: per-node nearest-neighbor (in
    space) links plus an MST over the positions for guaranteed connectivity. Returns
    [(a, b, weight)]."""
    ids = sorted(node_ids)
    pos = load_node_positions(db, ids)
    pairs = set()
    for nid in ids:
        k = _deterministic_k(nid)
        for peer in heapq.nsmallest(k + 1, ids, key=lambda o: _d2(pos[nid], pos[o])):
            if peer == nid:
                continue
            pairs.add((nid, peer) if nid < peer else (peer, nid))
    for a, b in _mst_pairs(pos, ids):
        pairs.add((a, b) if a < b else (b, a))
    return [(a, b, edge_weight(pos[a], pos[b], a, b)) for a, b in pairs]


def _is_connected(node_ids, edges):
    """BFS over (a, b) edges; True if every node in node_ids is reachable from one root."""
    adj = defaultdict(list)
    for a, b, *_ in edges:
        adj[a].append(b)
        adj[b].append(a)
    if not node_ids:
        return True
    root = next(iter(node_ids))
    seen = {root}
    q = deque([root])
    while q:
        u = q.popleft()
        for v in adj[u]:
            if v not in seen:
                seen.add(v)
                q.append(v)
    return len(seen) == len(node_ids)


def main():
    apply = os.getenv("ALLOW_DESTRUCTIVE_SCHEMA_REPAIR") == "1"

    with get_db() as db:
        node_ids = [r[0] for r in db.query(SpaceNode.id).all()]
        node_set = set(node_ids)
        existing_count = db.query(NodeConnection).count()

        new_edges = _build_edges(db, node_ids)
        connected = _is_connected(node_set, new_edges)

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

        # Apply: drop every edge, insert the rebuilt ones.
        db.query(NodeConnection).delete(synchronize_session=False)
        for a, b, w in new_edges:
            db.add(NodeConnection(node_a_id=a, node_b_id=b, weight=max(1, w)))

        # Snap in-flight ships to their current node so no journey references a dropped edge.
        db.query(Ship).filter(Ship.arrival_epoch_seconds != 0).update(
            {
                Ship.arrival_epoch_seconds: 0,
                Ship.departure_epoch_seconds: 0,
                Ship.final_arrival_epoch_seconds: 0,
                Ship.next_hop_node_id: None,
            },
            synchronize_session=False,
        )
        print("\nAPPLIED: edges rebuilt, ships snapped. (committed on exit)")


if __name__ == "__main__":
    main()
