"""Planet service layer."""
import threading
from collections import OrderedDict
from typing import Optional, List
from sqlalchemy import func
from sqlalchemy.orm import Session, selectinload

from models import NodeConnection, Planet, Ship, SpaceNode
from api.services import crud
from api.schemas.limits import PLANET_NAME_MAX_LENGTH
from game.economy import effective_cloaking, detection_tier
from game.galaxy_generation import is_reserved_planet_name
from repositories.space_nodes import load_node_positions
from game.galaxy_layout import node_positions


def _planet_query(db: Session):
    return db.query(Planet).options(selectinload(Planet.owner), selectinload(Planet.node))


def get_planet_by_id(db: Session, planet_id: int) -> Optional[Planet]:
    return _planet_query(db).filter(Planet.id == planet_id).first()


def get_planet_by_name(db: Session, name: str) -> Optional[Planet]:
    return (
        _planet_query(db)
        .join(SpaceNode, Planet.node_id == SpaceNode.id)
        .filter(SpaceNode.name == name)
        .first()
    )


def get_planets_by_owner(db: Session, owner_id: int) -> List[Planet]:
    return _planet_query(db).filter(Planet.owner_id == owner_id).all()


def get_all_planets(db: Session, skip: int = 0, limit: int = 10000) -> List[Planet]:
    return _planet_query(db).offset(skip).limit(limit).all()


def visible_planets_query(db: Session, player) -> object:
    """All planets are visible to every player (no per-player hiding). The `player` arg is kept for
    call-site compatibility."""
    return _planet_query(db)


def get_visible_planets(db: Session, player, skip: int = 0, limit: int = 10000) -> List[Planet]:
    return visible_planets_query(db, player).offset(skip).limit(limit).all()


def get_visible_planets_by_owner(db: Session, owner_id: int, player) -> List[Planet]:
    return visible_planets_query(db, player).filter(Planet.owner_id == owner_id).all()


def count_visible_planets(db: Session, player) -> int:
    return visible_planets_query(db, player).count()


def get_visible_planet_by_id(db: Session, planet_id: int, player) -> Optional[Planet]:
    return visible_planets_query(db, player).filter(Planet.id == planet_id).first()


def get_visible_planet_by_name(db: Session, name: str, player) -> Optional[Planet]:
    return (
        visible_planets_query(db, player)
        .join(SpaceNode, Planet.node_id == SpaceNode.id)
        .filter(SpaceNode.name == name)
        .first()
    )


def visible_node_ids(db: Session, player) -> set[int]:
    """All node ids are visible (full topology)."""
    return {row[0] for row in db.query(SpaceNode.id).all()}


def visible_nodes(db: Session, player) -> List[SpaceNode]:
    ids = visible_node_ids(db, player)
    if not ids:
        return []
    return db.query(SpaceNode).filter(SpaceNode.id.in_(ids)).all()


def can_player_see_node(db: Session, node_id: int, player) -> bool:
    return int(node_id) in visible_node_ids(db, player)


def map_edges(db: Session, player) -> list:
    """Edges to render on the map: the full graph topology (node id pairs + weight)."""
    return db.query(NodeConnection.node_a_id, NodeConnection.node_b_id, NodeConnection.weight).all()


def map_node_ids(db: Session, player) -> set[int]:
    """All node ids (full topology)."""
    return {row[0] for row in db.query(SpaceNode.id).all()}


def map_nodes(db: Session, player) -> List[SpaceNode]:
    """All nodes (full topology), in a single SELECT."""
    return db.query(SpaceNode).all()


def map_planets(db: Session, player) -> List[Planet]:
    """Visible planets for the map."""
    return visible_planets_query(db, player).all()


# ── full local galaxy graph (client downloads once, caches in IndexedDB, pans without the network) ──────

# Bump when the /galaxy/graph PAYLOAD SHAPE changes (new per-node fields, etc.) so clients drop their
# IndexedDB-cached graph even when the topology counts are unchanged.
_GRAPH_SCHEMA = "g4"  # bumped: graph now carries the sanctuary flag (`s`) — clients refetch once


def galaxy_version(db: Session, player) -> str:
    """Cheap signature of the galaxy TOPOLOGY (+ graph schema) the client polls to know whether its cached
    graph is stale. Changes when nodes/edges are added/removed (registration grows the galaxy) or the graph
    schema bumps."""
    n = db.query(func.count(SpaceNode.id)).scalar() or 0
    mx = db.query(func.max(SpaceNode.id)).scalar() or 0
    e = db.query(func.count(NodeConnection.node_a_id)).scalar() or 0
    return f"{_GRAPH_SCHEMA}:{n}-{mx}-{e}"


def galaxy_graph(db: Session, player) -> dict:
    """STATIC galaxy topology for full-local map rendering: every visible node (id + name + stored
    map position x/y + whether it carries a visible planet + capital flag) and every edge as an (a, b)
    pair. Positions are now stored (space_nodes.x/y, relaxed for non-overlap) and shipped so the client
    draws them directly instead of recomputing the id formula. Edge weight is omitted (unused client-side)."""
    node_rows = db.query(SpaceNode.id, SpaceNode.name, SpaceNode.x, SpaceNode.y).all()
    # Stored x/y come straight from this query; only nodes still missing a position (pre-relax / not yet
    # placed) need the arm-formula fallback, computed just for those ids — never re-query x/y for the
    # whole galaxy (an IN-list over every node id was the slow part).
    _missing = [i for (i, _nm, x, y) in node_rows if x is None or y is None]
    _fallback = node_positions(_missing) if _missing else {}
    # Planet info per node. A node with no planet renders as a plain node, not a coloured planet. `pid` =
    # planet id (for /planets/{id} detail on selection). `c` = capital (immutable, safe to cache). Neither
    # appearance (terraform/cosmetic) NOR sanctuary is baked here: both are owner-mutable WITHOUT changing the
    # topology version this graph is cached under, so they ride live snapshots (galaxy_appearance /
    # galaxy_sanctuaries) instead — otherwise a stale IndexedDB graph would show wrong terraform/sanctuaries.
    pinfo = {
        nid: (pid, bool(cap))
        for (nid, pid, cap) in visible_planets_query(db, player).with_entities(
            Planet.node_id, Planet.id, Planet.is_capital,
        ).all()
    }
    nodes = []
    for (i, nm, x, y) in node_rows:
        info = pinfo.get(i)
        if x is None or y is None:
            x, y = _fallback[i]
        n = {"id": i, "name": nm, "x": x, "y": y, "p": 1 if info else 0,
             "c": 1 if (info and info[1]) else 0}
        if info:
            n["pid"] = info[0]
        nodes.append(n)
    edges = [[a, b] for (a, b, _w) in map_edges(db, player)]
    return {"nodes": nodes, "edges": edges}


def galaxy_ownership(db: Session, player) -> dict:
    """Live ownership snapshot: [node_id, owner_id] for every visible OWNED planet (unowned omitted →
    neutral on the client). Small (ints only); fetched once at boot, then kept fresh via SSE deltas."""
    rows = visible_planets_query(db, player).with_entities(Planet.node_id, Planet.owner_id).all()
    return {"owners": [[nid, oid] for (nid, oid) in rows if oid is not None]}


def galaxy_appearance(db: Session, player) -> dict:
    """Live appearance snapshot: [node_id, [atmosphere, temperature, grass, plants, trees, hue]] for every
    visible planet, driving the in-map dive globe skins. Kept OUT of the cached static graph so terraforms
    show on the map without a topology re-download; fetched at boot, then kept fresh via SSE deltas. Unlike
    ownership this is NOT sparse — every visible planet is sent, since there is no single default to assume
    client-side (and future per-planet random baselines would break an 'absence = barren' shorthand)."""
    rows = visible_planets_query(db, player).with_entities(
        Planet.node_id, Planet.atmosphere, Planet.temperature,
        Planet.grass, Planet.plants, Planet.trees, Planet.hue,
    ).all()
    return {"appearance": [[nid, [a or 0, t or 0, g or 0, pl or 0, tr or 0, hue]]
                           for (nid, a, t, g, pl, tr, hue) in rows]}


def galaxy_sanctuaries(db: Session, player) -> dict:
    """Live sanctuary snapshot: the node_ids of every visible sanctuary planet. Kept OUT of the cached
    static graph because sanctuary is owner-toggled WITHOUT bumping the topology version — so a cached graph
    would go stale (no chat button / no sanctuary star). Fetched at boot and on resync; SSE 'planet' deltas
    keep it fresh in between."""
    rows = visible_planets_query(db, player).with_entities(Planet.node_id, Planet.is_sanctuary).all()
    return {"sanctuaries": [nid for (nid, s) in rows if s]}




# Map positions are now stored (space_nodes.x/y) and change only on a one-time relax (which coincides
# with a redeploy/restart that clears this cache), so caching bounds per node-set signature stays valid.
# Loading every node's position to derive the galaxy bounds on each /nodes request held the request's DB
# connection long enough to exhaust the pool under concurrent map loads — so cache positions + bounds.
_positions_lock = threading.Lock()
_positions_cache: "OrderedDict[tuple, dict]" = OrderedDict()
_POSITIONS_CACHE_MAX = 8


def _node_set_sig(ids: set[int]) -> tuple:
    # Cheap, collision-safe signature (all C-level): count/max/min track galaxy growth and the rare
    # restricted/onboarding subsets; sum distinguishes two same-size visible sets that differ only by
    # which interior node is hidden (so a per-player set never reuses another's cached positions).
    if not ids:
        return (0, 0, 0, 0)
    return (len(ids), max(ids), min(ids), sum(ids))


def _positions_and_bounds(db: Session, ids: set[int]) -> dict:
    """Cached {positions, bounds} for a visible node-id set, read from the stored space_nodes.x/y (with
    the formula fallback for any node missing a stored position). Computed once per distinct set and
    reused across requests; invalidated naturally by the restart that follows a relax."""
    sig = _node_set_sig(ids)
    with _positions_lock:
        hit = _positions_cache.get(sig)
        if hit is not None:
            _positions_cache.move_to_end(sig)
            return hit
    positions = load_node_positions(db, ids)
    bounds = None
    if positions:
        xs = [p[0] for p in positions.values()]
        ys = [p[1] for p in positions.values()]
        min_x, max_x, min_y, max_y = min(xs), max(xs), min(ys), max(ys)
        bounds = {
            "minX": min_x, "rangeX": (max_x - min_x) or 1,
            "minY": min_y, "rangeY": (max_y - min_y) or 1,
            "minZ": 0, "rangeZ": 1,
        }
    entry = {"positions": positions, "bounds": bounds}
    with _positions_lock:
        _positions_cache[sig] = entry
        _positions_cache.move_to_end(sig)
        while len(_positions_cache) > _POSITIONS_CACHE_MAX:
            _positions_cache.popitem(last=False)
    return entry


def galaxy_bounds(db: Session, player) -> Optional[dict]:
    """Full-galaxy extent over all visible nodes, in the shape the client's computeLayoutBounds
    produces, so the map can fit() / frame the whole galaxy even when only a window is loaded."""
    return _positions_and_bounds(db, visible_node_ids(db, player))["bounds"]


def create_planet(db: Session, planet_data: dict) -> Planet:
    return crud.create(db, Planet, planet_data)


def update_planet(db: Session, planet_id: int, update_data: dict) -> Optional[Planet]:
    new_name = update_data.pop("name", None)
    planet = crud.update(db, Planet, planet_id, update_data)
    if planet and new_name is not None:
        node = db.get(SpaceNode, planet.node_id)
        if node:
            clean = new_name.strip()
            if not clean:
                from fastapi import HTTPException
                raise HTTPException(status_code=400, detail="Planet name is required")
            if len(clean) > PLANET_NAME_MAX_LENGTH:
                from fastapi import HTTPException
                raise HTTPException(
                    status_code=400,
                    detail=f"Planet name must be {PLANET_NAME_MAX_LENGTH} characters or fewer",
                )
            if is_reserved_planet_name(clean):
                from fastapi import HTTPException
                raise HTTPException(status_code=400, detail=f"Name '{clean}' is reserved")
            dup = db.query(SpaceNode).filter(
                SpaceNode.name == clean, SpaceNode.id != planet.node_id
            ).first()
            if dup is not None:
                from fastapi import HTTPException
                raise HTTPException(status_code=400, detail=f"Name '{clean}' is already in use")
            node.name = clean
            db.flush()
            db.refresh(planet)
    return planet


def delete_planet(db: Session, planet_id: int) -> bool:
    return crud.delete(db, Planet, planet_id)


def count_planets(db: Session) -> int:
    return db.query(Planet).count()


def planet_detected_ships(db: Session, planet: Planet) -> List[tuple[Ship, str]]:
    """Co-orbiting ships visible from the planet. Non-cloaked ships are always contact-visible.
    Ships belonging to the planet owner are excluded.
    """
    ships = (
        db.query(Ship)
        .options(selectinload(Ship.owner))
        .filter(
            Ship.current_node_id == planet.node_id,
            Ship.arrival_epoch_seconds == 0,
        )
        .all()
    )

    rows = []
    for s in ships:
        if s.owner_id == planet.owner_id:
            continue
        tier = detection_tier(0, effective_cloaking(db, s))
        if tier == "hidden":
            continue
        rows.append((s, tier))
    return rows
