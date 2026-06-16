"""Graph utilities: neighbor lookup, edge weight, and Dijkstra pathfinding.

The galaxy is a pure graph (no coordinates); edges and their weights are created by
game/galaxy_generation.py at generation time, not derived from geometry here."""

import heapq
from collections import defaultdict
from typing import Optional

from models import NodeConnection, SpaceNode


def neighbors(db, node_id: int) -> list[SpaceNode]:
    """Return SpaceNodes adjacent to node_id in the graph."""
    rows = db.query(NodeConnection).filter(
        (NodeConnection.node_a_id == node_id) | (NodeConnection.node_b_id == node_id)
    ).all()
    if not rows:
        return []
    neighbor_ids = [
        r.node_b_id if r.node_a_id == node_id else r.node_a_id
        for r in rows
    ]
    return db.query(SpaceNode).filter(SpaceNode.id.in_(neighbor_ids)).all()


def edge_weight(db, node_a_id: int, node_b_id: int) -> Optional[int]:
    """Return the weight of the direct edge between two nodes, or None."""
    a, b = min(node_a_id, node_b_id), max(node_a_id, node_b_id)
    row = db.query(NodeConnection).filter(
        NodeConnection.node_a_id == a,
        NodeConnection.node_b_id == b,
    ).first()
    return row.weight if row else None


def dijkstra_path(db, from_id: int, to_id: int) -> Optional[list[int]]:
    """Return the minimum-weight path as a list of node IDs, or None if unreachable."""
    if from_id == to_id:
        return [from_id]

    # Load the whole edge set once and run Dijkstra in memory; querying neighbors per
    # popped node turns one pathfind into O(V) round-trips, which is slow on a large graph.
    adj: dict[int, list[tuple[int, int]]] = defaultdict(list)
    for a, b, w in db.query(
        NodeConnection.node_a_id, NodeConnection.node_b_id, NodeConnection.weight
    ).all():
        adj[a].append((b, w))
        adj[b].append((a, w))

    dist: dict[int, int] = {from_id: 0}
    prev: dict[int, int] = {}
    heap = [(0, from_id)]

    while heap:
        d, u = heapq.heappop(heap)
        if d > dist.get(u, float("inf")):
            continue
        if u == to_id:
            path: list[int] = []
            node = u
            while node in prev:
                path.append(node)
                node = prev[node]
            path.append(from_id)
            return list(reversed(path))
        for v, w in adj[u]:
            nd = d + w
            if nd < dist.get(v, float("inf")):
                dist[v] = nd
                prev[v] = u
                heapq.heappush(heap, (nd, v))

    return None


def nodes_within_hops(db, from_id: Optional[int], hops: int) -> set[int]:
    """Set of node ids within `hops` graph edges of from_id (unweighted BFS), including from_id
    itself at depth 0. `hops <= 0` yields just {from_id}; a None origin yields the empty set.

    The frontier is expanded one level at a time with a single bounded edge query per level, so the
    cost scales with the reachable neighbourhood (and stops early once it stops growing) rather than
    with the whole graph — unlike loading every edge for a single-source pass."""
    if from_id is None:
        return set()
    reached = {from_id}
    frontier = {from_id}
    for _ in range(max(0, hops)):
        if not frontier:
            break
        rows = db.query(NodeConnection.node_a_id, NodeConnection.node_b_id).filter(
            NodeConnection.node_a_id.in_(frontier) | NodeConnection.node_b_id.in_(frontier)
        ).all()
        nxt = set()
        for a, b in rows:
            if a not in reached:
                nxt.add(a)
            if b not in reached:
                nxt.add(b)
        reached |= nxt
        frontier = nxt
    return reached


def dijkstra_distances(db, from_id: int) -> dict[int, int]:
    """Return the minimum edge-weight distance from from_id to every reachable node.

    Single-source Dijkstra over the whole edge set (loaded once), run to completion with no early
    exit, so one call yields distances to all nodes — used to pick the nearest target without a
    separate pathfind per candidate. from_id maps to 0; unreachable nodes are absent from the map."""
    adj: dict[int, list[tuple[int, int]]] = defaultdict(list)
    for a, b, w in db.query(
        NodeConnection.node_a_id, NodeConnection.node_b_id, NodeConnection.weight
    ).all():
        adj[a].append((b, w))
        adj[b].append((a, w))

    dist: dict[int, int] = {from_id: 0}
    heap = [(0, from_id)]
    while heap:
        d, u = heapq.heappop(heap)
        if d > dist.get(u, float("inf")):
            continue
        for v, w in adj[u]:
            nd = d + w
            if nd < dist.get(v, float("inf")):
                dist[v] = nd
                heapq.heappush(heap, (nd, v))
    return dist
