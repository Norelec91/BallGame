"""Planet service layer."""
import threading
from collections import OrderedDict
from typing import Optional, List
from sqlalchemy import func, or_
from sqlalchemy.orm import Session, selectinload

from models import NodeConnection, Planet, Ship, SpaceNode
from api.services import crud
from api.schemas.limits import PLANET_NAME_MAX_LENGTH
from game.economy import effective_cloaking, detection_tier
from game.galaxy_generation import is_reserved_planet_name
from game.galaxy_layout import node_positions
from repositories.players import onboarding_owner_ids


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


def _can_see_all(player) -> bool:
    return bool(getattr(player, "is_admin", False) or getattr(player, "is_owner", False))


def _player_id(player_or_id) -> int:
    return int(getattr(player_or_id, "id", player_or_id))


def restricted_tutorial_node_ids(db: Session, player_or_id) -> Optional[set[int]]:
    player_id = _player_id(player_or_id)
    tutorial_node_ids = [
        row[0] for row in db.query(Planet.node_id)
        .filter(
            Planet.tutorial_owner_id == player_id,
            Planet.owner_id.is_(None),
        )
        .all()
    ]
    if not tutorial_node_ids:
        return None

    owned_node_ids = [
        row[0] for row in db.query(Planet.node_id)
        .filter(Planet.owner_id == player_id)
        .all()
    ]
    if len(owned_node_ids) > 1:
        return None
    return set(owned_node_ids) | set(tutorial_node_ids)


def visible_planets_query(db: Session, player) -> object:
    query = _planet_query(db)
    if _can_see_all(player):
        return query

    player_id = _player_id(player)
    restricted = restricted_tutorial_node_ids(db, player_id)
    if restricted is not None:
        return query.filter(Planet.node_id.in_(restricted))

    query = query.filter(or_(
        Planet.tutorial_owner_id.is_(None),
        Planet.tutorial_owner_id == player_id,
        Planet.owner_id == player_id,
    ))
    # Hide the capital of players still in onboarding (their unclaimed tutorial colony is already
    # hidden above); it goes public once they finish onboarding. The viewer keeps their own capital.
    hidden_owner_ids = onboarding_owner_ids(db) - {player_id}
    if hidden_owner_ids:
        query = query.filter(or_(
            Planet.owner_id.is_(None),
            Planet.owner_id.notin_(hidden_owner_ids),
        ))
    return query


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
    if _can_see_all(player):
        return {row[0] for row in db.query(SpaceNode.id).all()}

    player_id = _player_id(player)
    restricted = restricted_tutorial_node_ids(db, player_id)
    if restricted is not None:
        return restricted

    hidden_tutorial_nodes = {
        row[0] for row in db.query(Planet.node_id)
        .filter(
            Planet.tutorial_owner_id.isnot(None),
            Planet.tutorial_owner_id != player_id,
            or_(Planet.owner_id.is_(None), Planet.owner_id != player_id),
        )
        .all()
    }
    return {
        row[0] for row in db.query(SpaceNode.id).all()
        if row[0] not in hidden_tutorial_nodes
    }


def visible_nodes(db: Session, player) -> List[SpaceNode]:
    ids = visible_node_ids(db, player)
    if not ids:
        return []
    return db.query(SpaceNode).filter(SpaceNode.id.in_(ids)).all()


def can_player_see_node(db: Session, node_id: int, player) -> bool:
    return int(node_id) in visible_node_ids(db, player)


def map_edges(db: Session, player) -> list:
    """Edges to render on the map. Normal players get the full graph topology, so the drawn
    map is always a single connected component even though hidden tutorial colonies sit on
    connecting paths (those colonies stay non-interactive via the planet list, which is what
    actually enforces privacy — the map skeleton is not sensitive). Onboarding players keep
    their restricted view: only edges fully inside their deliberately small node set."""
    q = db.query(NodeConnection.node_a_id, NodeConnection.node_b_id, NodeConnection.weight)
    restricted = restricted_tutorial_node_ids(db, player)
    if restricted is not None:
        if not restricted:
            return []
        q = q.filter(NodeConnection.node_a_id.in_(restricted), NodeConnection.node_b_id.in_(restricted))
    return q.all()


def map_node_ids(db: Session, player) -> set[int]:
    """Nodes to render. Normal players see the full node topology (so every edge is anchored
    and the map stays connected); onboarding players keep their restricted set."""
    restricted = restricted_tutorial_node_ids(db, player)
    if restricted is not None:
        return set(restricted)
    return {row[0] for row in db.query(SpaceNode.id).all()}


def map_nodes(db: Session, player) -> List[SpaceNode]:
    """Nodes to render. Normal players get the full node topology in a single SELECT, instead of
    fetching every id and re-querying with a giant IN (slow on a galaxy of thousands of nodes);
    onboarding players keep their small restricted set."""
    restricted = restricted_tutorial_node_ids(db, player)
    if restricted is None:
        return db.query(SpaceNode).all()
    if not restricted:
        return []
    return db.query(SpaceNode).filter(SpaceNode.id.in_(restricted)).all()


def map_planets(db: Session, player) -> List[Planet]:
    """Visible planets for the map."""
    return visible_planets_query(db, player).all()


# ── full local galaxy graph (client downloads once, caches in IndexedDB, pans without the network) ──────

# Bump when the /galaxy/graph PAYLOAD SHAPE changes (new per-node fields, etc.) so clients drop their
# IndexedDB-cached graph even when the topology counts are unchanged.
_GRAPH_SCHEMA = "g2"


def galaxy_version(db: Session, player) -> str:
    """Cheap signature of the galaxy TOPOLOGY (+ graph schema) the client polls to know whether its cached
    graph is stale. Changes when nodes/edges are added/removed (registration grows the galaxy) or the graph
    schema bumps. Onboarding players get a per-restricted-set version so it invalidates when onboarding ends."""
    restricted = restricted_tutorial_node_ids(db, player)
    if restricted is not None:
        return f"{_GRAPH_SCHEMA}:onb:" + ",".join(str(x) for x in sorted(restricted))
    n = db.query(func.count(SpaceNode.id)).scalar() or 0
    mx = db.query(func.max(SpaceNode.id)).scalar() or 0
    e = db.query(func.count(NodeConnection.node_a_id)).scalar() or 0
    return f"{_GRAPH_SCHEMA}:{n}-{mx}-{e}"


def galaxy_graph(db: Session, player) -> dict:
    """STATIC galaxy topology for full-local map rendering: every visible node (id + name + whether it
    carries a visible planet + capital flag) and every edge as an (a, b) pair. Positions are NOT included
    (the client derives them from the id). Edge weight is omitted (unused client-side)."""
    restricted = restricted_tutorial_node_ids(db, player)
    nq = db.query(SpaceNode.id, SpaceNode.name)
    if restricted is not None:
        if not restricted:
            return {"nodes": [], "edges": []}
        nq = nq.filter(SpaceNode.id.in_(restricted))
    node_rows = nq.all()
    # Planet info from the VISIBLE planet set (hides onboarding capitals etc.); a node whose planet is
    # hidden stays in the topology but renders as a plain node, not a coloured planet. `pid` = planet id
    # (for /planets/{id} detail on selection); `ap` = [atmosphere, temperature, grass, plants, trees, hue]
    # so the in-map 3D globes skin locally with NO per-planet detail fetch. Appearance rides in the cached
    # graph (cosmetic; the owner's live terraforms update via SSE, others' are eventual until a re-download).
    pinfo = {
        nid: (pid, bool(cap), [a or 0, t or 0, g or 0, pl or 0, tr or 0, hue])
        for (nid, pid, cap, a, t, g, pl, tr, hue) in visible_planets_query(db, player).with_entities(
            Planet.node_id, Planet.id, Planet.is_capital,
            Planet.atmosphere, Planet.temperature, Planet.grass, Planet.plants, Planet.trees, Planet.hue,
        ).all()
    }
    nodes = []
    for (i, nm) in node_rows:
        info = pinfo.get(i)
        n = {"id": i, "name": nm, "p": 1 if info else 0, "c": 1 if (info and info[1]) else 0}
        if info:
            n["pid"] = info[0]
            n["ap"] = info[2]
        nodes.append(n)
    edges = [[a, b] for (a, b, _w) in map_edges(db, player)]
    return {"nodes": nodes, "edges": edges}


def galaxy_ownership(db: Session, player) -> dict:
    """Live ownership snapshot: [node_id, owner_id] for every visible OWNED planet (unowned omitted →
    neutral on the client). Small (ints only); fetched once at boot, then kept fresh via SSE deltas."""
    rows = visible_planets_query(db, player).with_entities(Planet.node_id, Planet.owner_id).all()
    return {"owners": [[nid, oid] for (nid, oid) in rows if oid is not None]}




# Map positions are a pure function of the node-id SET (game.galaxy_layout.node_positions), and that set
# changes only when the galaxy grows. Recomputing node_positions to derive the galaxy bounds on every
# /nodes request (O(N) trig/hash over the whole galaxy) held the request's DB connection long enough to
# exhaust the pool under concurrent map loads — so cache positions + bounds per node-set signature.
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


def _positions_and_bounds(ids: set[int]) -> dict:
    """Cached {positions, bounds} for a visible node-id set. node_positions + the full extent are pure
    functions of the ids, so they are computed once per distinct set and reused across requests."""
    sig = _node_set_sig(ids)
    with _positions_lock:
        hit = _positions_cache.get(sig)
        if hit is not None:
            _positions_cache.move_to_end(sig)
            return hit
    positions = node_positions(ids)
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
    return _positions_and_bounds(visible_node_ids(db, player))["bounds"]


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
    Ships belonging to the planet owner are excluded, as are ships of players still in onboarding.
    """
    hidden_owner_ids = onboarding_owner_ids(db)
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
        if s.owner_id in hidden_owner_ids:
            continue
        tier = detection_tier(0, effective_cloaking(db, s))
        if tier == "hidden":
            continue
        rows.append((s, tier))
    return rows
