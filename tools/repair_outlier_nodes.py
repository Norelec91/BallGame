"""One-time repair: pull post-gap "outlier" nodes back to the dense rim of the disk.

The map position of a node is r = GALAXY_DISK_SPACING * sqrt(id) (game/galaxy_layout.py),
a pure function of its id. When the id sequence jumps past a hole (nodes created then
deleted, or rolled-back inserts that still burn ids), the few nodes minted afterwards get
ids far above the dense block and render far OUTSIDE the disk, joined to the rim by a single
long nearest-neighbor edge — visually "breaking the spiral".

This compacts every node sitting past the first gap into the lowest free ids right after the
dense block, repoints every reference to those nodes, and re-wires ONLY those nodes' edges
(their nearest neighbors in space at the NEW position). All other nodes' edges are untouched.
Finally it resets space_nodes' id sequence to max(id)+1 so future nodes keep filling densely.

References repointed (every FK to space_nodes.id, see models.py):
  - planets.node_id            (CASCADE, UNIQUE)   -> the planet on the node
  - ships.current_node_id      (SET NULL)          -> ships parked on it
  - ships.destination_node_id  (SET NULL)          -> ships heading there
  - ships.next_hop_node_id     (SET NULL)          -> ships' next hop
  - items.node_id              (CASCADE)           -> a space depot at the node
  - node_connections           (CASCADE)           -> the node's edges (dropped + rebuilt)

Safety:
  - Dry run by default: prints the renumber map + full blast radius, writes NOTHING.
  - Applies only when ALLOW_DESTRUCTIVE_SCHEMA_REPAIR=1, in a single transaction.
  - Takes the same advisory lock as live node minting, so it is safe to run while the app is up.
  - Refuses to commit (raises -> rollback) if the resulting graph is not fully connected.
  - Targets are the lowest FREE ids after the dense block, so they never collide with a live node.

Usage (from repo root, where .env points at the DB you mean to touch):
    python tools/repair_outlier_nodes.py                                    # dry run
    ALLOW_DESTRUCTIVE_SCHEMA_REPAIR=1 python tools/repair_outlier_nodes.py   # apply
"""
import heapq
import os
import sys
from collections import defaultdict, deque

# Allow running as a plain script from the repo root.
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from dotenv import load_dotenv

load_dotenv()  # read DB_*/DATABASE_URL from .env, like the other tools (reset_db, simulate_players)

from sqlalchemy import func, text

from database import get_db
from models import Item, NodeConnection, Planet, Ship, SpaceNode
from game.galaxy_layout import _hash01, edge_weight
from game.constants import BRIDGE_NEIGHBORS_MAX, BRIDGE_NEIGHBORS_MIN
from game.galaxy_generation import _NODE_ALLOC_LOCK
from repositories.space_nodes import load_node_positions


def _deterministic_k(node_id: int) -> int:
    """Reproducible link count in [MIN, MAX] for a node (re-runs rebuild the same edges)."""
    span = BRIDGE_NEIGHBORS_MAX - BRIDGE_NEIGHBORS_MIN + 1
    return BRIDGE_NEIGHBORS_MIN + int(_hash01(node_id * 2 + 3) * span)


def _d2(pa, pb) -> float:
    dx = pa[0] - pb[0]; dy = pa[1] - pb[1]
    return dx * dx + dy * dy


def _dense_max(ids_sorted: list[int]) -> int:
    """End of the initial contiguous run (the dense disk); everything past it is an outlier."""
    dmax = ids_sorted[0]
    for i in ids_sorted[1:]:
        if i == dmax + 1:
            dmax = i
        else:
            break
    return dmax


def _new_edges_for(db, new_ids: list[int], all_ids: list[int]) -> list[tuple[int, int, int]]:
    """Nearest-neighbor edges (in space) for the renumbered nodes only. Each new node links to
    its _deterministic_k nearest among ALL nodes; weights scale with the drawn distance."""
    pos = load_node_positions(db, all_ids)
    pairs: set[tuple[int, int]] = set()
    for nid in new_ids:
        k = _deterministic_k(nid)
        others = [o for o in all_ids if o != nid]
        for peer in heapq.nsmallest(k, others, key=lambda o: _d2(pos[nid], pos[o])):
            pairs.add((nid, peer) if nid < peer else (peer, nid))
    return [(a, b, max(1, edge_weight(pos[a], pos[b], a, b))) for a, b in pairs]


def _connected(node_set: set[int], edges) -> bool:
    """BFS connectivity over (a, b[, w]) edges."""
    if not node_set:
        return True
    adj = defaultdict(list)
    for a, b, *_ in edges:
        adj[a].append(b); adj[b].append(a)
    root = next(iter(node_set))
    seen = {root}; q = deque([root])
    while q:
        u = q.popleft()
        for v in adj[u]:
            if v not in seen:
                seen.add(v); q.append(v)
    return len(seen) == len(node_set)


def main():
    apply = os.getenv("ALLOW_DESTRUCTIVE_SCHEMA_REPAIR") == "1"

    with get_db() as db:
        # Serialize against live node minting (galaxy_generation._allocate_node takes the same
        # advisory lock), so a concurrent registration can't allocate an id off the stale MAX
        # while we compact. Held until this transaction ends.
        db.execute(text("SELECT pg_advisory_xact_lock(:k)"), {"k": _NODE_ALLOC_LOCK})
        ids = sorted(r[0] for r in db.query(SpaceNode.id).all())
        if not ids:
            print("no nodes — nothing to do.")
            return
        dmax = _dense_max(ids)
        outliers = [i for i in ids if i > dmax]
        if not outliers:
            print(f"dense block 1..{dmax}, no nodes past it — nothing to do.")
            return

        used = set(ids)
        targets: list[int] = []
        cand = dmax + 1
        while len(targets) < len(outliers):
            if cand not in used:
                targets.append(cand)
            cand += 1
        mapping = dict(zip(outliers, targets))  # old_id -> new_id (both ascending)

        meta = {r.id: (r.type, r.name) for r in db.query(SpaceNode).filter(SpaceNode.id.in_(outliers))}

        # ── Report (blast radius) ────────────────────────────────────────────
        print(f"nodes={len(ids)}  dense block = 1..{dmax}")
        print(f"outliers past the gap: {outliers}")
        print(f"renumber map: " + ", ".join(f"{o}->{n}" for o, n in mapping.items()))
        print("per-outlier references to repoint:")
        for old, new in mapping.items():
            typ, name = meta[old]
            planet_owner = db.query(Planet.owner_id).filter(Planet.node_id == old).scalar()
            n_cur = db.query(Ship).filter(Ship.current_node_id == old).count()
            n_dst = db.query(Ship).filter(Ship.destination_node_id == old).count()
            n_hop = db.query(Ship).filter(Ship.next_hop_node_id == old).count()
            n_items = db.query(Item).filter(Item.node_id == old).count()
            n_edges = db.query(NodeConnection).filter(
                (NodeConnection.node_a_id == old) | (NodeConnection.node_b_id == old)
            ).count()
            owner_txt = "free" if planet_owner is None else f"owner={planet_owner}"
            print(f"  {old}->{new}  name={name!r:35} {owner_txt:12} "
                  f"ships(cur/dst/hop)={n_cur}/{n_dst}/{n_hop} items={n_items} old_edges={n_edges}")

        # ── Plan the new edges + connectivity, in memory ─────────────────────
        post_ids = sorted((used - set(outliers)) | set(targets))
        new_edges = _new_edges_for(db, targets, post_ids)
        # Surviving edges = all existing edges not incident to an outlier (non-outlier ids are
        # unchanged), plus the rebuilt edges for the renumbered nodes.
        surviving = [
            (a, b) for a, b in db.query(NodeConnection.node_a_id, NodeConnection.node_b_id).all()
            if a not in mapping and b not in mapping
        ]
        connected = _connected(set(post_ids), surviving + [(a, b) for a, b, _ in new_edges])
        weights = [w for _, _, w in new_edges]
        print(f"new edges for renumbered nodes: {len(new_edges)} "
              f"(weight min={min(weights)} max={max(weights)})")
        print(f"resulting graph connected: {connected}")
        if not connected:
            raise RuntimeError("resulting graph would be disconnected — aborting (rolled back)")

        if not apply:
            print("\nDRY RUN — nothing written. Set ALLOW_DESTRUCTIVE_SCHEMA_REPAIR=1 to apply.")
            return

        # ── Apply (single transaction; get_db commits on clean exit) ─────────
        for old, new in mapping.items():
            typ, _ = meta[old]
            # Insert the destination node first (temp empty name dodges the partial unique
            # index on name) so the FK targets exist before we repoint anything to them.
            db.execute(text("INSERT INTO space_nodes (id, type, name) VALUES (:id, :type, '')"),
                       {"id": new, "type": typ})
            db.execute(text("UPDATE planets SET node_id=:new WHERE node_id=:old"), {"new": new, "old": old})
            db.execute(text("UPDATE ships SET current_node_id=:new WHERE current_node_id=:old"), {"new": new, "old": old})
            db.execute(text("UPDATE ships SET destination_node_id=:new WHERE destination_node_id=:old"), {"new": new, "old": old})
            db.execute(text("UPDATE ships SET next_hop_node_id=:new WHERE next_hop_node_id=:old"), {"new": new, "old": old})
            db.execute(text("UPDATE items SET node_id=:new WHERE node_id=:old"), {"new": new, "old": old})
            # Old node now unreferenced; deleting it cascades its (wrong, long) edges away.
            db.execute(text("DELETE FROM space_nodes WHERE id=:old"), {"old": old})

        # Restore the real names now that every old row (and its name) is gone.
        for old, new in mapping.items():
            _, name = meta[old]
            if name:
                db.execute(text("UPDATE space_nodes SET name=:name WHERE id=:new"),
                           {"name": name, "new": new})

        # Re-wire ONLY the renumbered nodes; ON CONFLICT dedupes sibling-to-sibling pairs.
        for a, b, w in new_edges:
            db.execute(
                text("INSERT INTO node_connections (node_a_id, node_b_id, weight) "
                     "VALUES (:a, :b, :w) ON CONFLICT DO NOTHING"),
                {"a": a, "b": b, "w": w},
            )

        # Re-anchor the id sequence to the new (now contiguous) max so future nodes stay dense.
        seq = db.execute(text("SELECT pg_get_serial_sequence('space_nodes', 'id')")).scalar()
        maxid = db.query(func.max(SpaceNode.id)).scalar()
        if seq:
            db.execute(text("SELECT setval(:s, :v, true)"), {"s": seq, "v": maxid})

        # Final safety: verify connectivity against what we actually wrote.
        all_ids_now = {r[0] for r in db.query(SpaceNode.id).all()}
        all_edges_now = db.query(NodeConnection.node_a_id, NodeConnection.node_b_id).all()
        if not _connected(all_ids_now, all_edges_now):
            raise RuntimeError("post-apply graph is disconnected — aborting (rolled back)")

        print(f"\nAPPLIED: {len(mapping)} nodes renumbered, {len(new_edges)} edges rebuilt, "
              f"sequence reset to {maxid + 1}. (committed on exit)")


if __name__ == "__main__":
    main()
