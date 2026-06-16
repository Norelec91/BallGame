"""Space-node map positions: the stored source of truth, with formula fallback.

Node positions used to be a pure function of the id (the spiral-arm disk in game/galaxy_layout.py),
but a random jitter occasionally dropped two nodes (near-)coincident. Positions are now PERSISTED on
space_nodes.x/y (seeded from the formula, then relaxed to a guaranteed minimum separation by
tools/relax_positions.py). This module is the single accessor: it reads the stored x/y and falls back
to the formula for any node whose position has not been written yet (NULL) — so the map, the edge
wiring and the bounds all agree on one set of positions.
"""
from models import SpaceNode
from game.galaxy_layout import node_positions


def load_node_positions(db, ids=None) -> dict[int, tuple[float, float]]:
    """{id: (x, y)} for the given node ids (default: all nodes). Stored x/y when present, else the
    deterministic arm formula (node_positions) — so newly minted nodes without a stored position, and
    a pre-relax database, both still resolve to a sane point."""
    q = db.query(SpaceNode.id, SpaceNode.x, SpaceNode.y)
    if ids is not None:
        ids = list(ids)
        q = q.filter(SpaceNode.id.in_(ids))
    out: dict[int, tuple[float, float]] = {}
    missing: list[int] = []
    for nid, x, y in q.all():
        if x is None or y is None:
            missing.append(nid)
        else:
            out[nid] = (x, y)
    if missing:
        formula = node_positions(missing)
        for nid in missing:
            out[nid] = formula[nid]
    return out
