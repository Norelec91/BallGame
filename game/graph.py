"""Graph utilities: neighbor lookup, edge weight, Dijkstra pathfinding, and
procedural edge generation for new nodes."""

import heapq
import math
from typing import Optional

from .constants import GRAPH_CONNECTIONS_PER_NODE
from models import NodeConnection, SpaceNode


def _dist(a: SpaceNode, b: SpaceNode) -> int:
    return math.isqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2)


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
        for edge in db.query(NodeConnection).filter(
            (NodeConnection.node_a_id == u) | (NodeConnection.node_b_id == u)
        ).all():
            v = edge.node_b_id if edge.node_a_id == u else edge.node_a_id
            nd = d + edge.weight
            if nd < dist.get(v, float("inf")):
                dist[v] = nd
                prev[v] = u
                heapq.heappush(heap, (nd, v))

    return None


def connect_node(db, new_node: SpaceNode, k: int = GRAPH_CONNECTIONS_PER_NODE) -> None:
    """Connect new_node to the k closest existing nodes by 3D distance.

    Edges are stored with node_a_id < node_b_id (undirected invariant).
    """
    rows = (
        db.query(SpaceNode.id, SpaceNode.x, SpaceNode.y, SpaceNode.z)
        .filter(SpaceNode.id != new_node.id)
        .all()
    )
    if not rows:
        return

    def dist_to(r) -> int:
        return math.isqrt((new_node.x - r.x) ** 2 + (new_node.y - r.y) ** 2 + (new_node.z - r.z) ** 2)

    for n in heapq.nsmallest(k, rows, key=dist_to):
        a, b = (new_node.id, n.id) if new_node.id < n.id else (n.id, new_node.id)
        db.add(NodeConnection(node_a_id=a, node_b_id=b, weight=max(1, dist_to(n))))
