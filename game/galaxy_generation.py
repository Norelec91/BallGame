"""On-demand procedural galaxy generation.

The galaxy is a pure graph: nodes joined by weighted edges, with no coordinates and no clusters.
Each new node links to a random 1..BRIDGE_NEIGHBORS_MAX of its nearest neighbors IN SPACE on the
spiral-arm disk (always including the single nearest, so it joins the connected graph), and the
edge weights scale with the drawn distance (game/galaxy_layout.py), so the map a player sees
matches the travel graph. New neutral planets are minted on demand; ids grow outward.

The Doronzo Empire is a hostile NPC. Its planets are identified by their owner (the NPC), not by
any grouping. They are not auto-seeded or replenished: a planet lost to a player is never replaced,
so the empire can only shrink over time.
"""

import heapq
import logging
import math
import random
import time
from collections import defaultdict, deque

from sqlalchemy import text
from sqlalchemy.orm import aliased

from models import ItemCatalog, NodeConnection, Planet, Player, Ship, SpaceNode

from .biology import sync_names
from .constants import (
    BALL_COLORS,
    BALL_COLOR_WEIGHTS,
    BRIDGE_NEIGHBORS_MAX,
    BRIDGE_NEIGHBORS_MIN,
    GALAXY_MIN_NODE_DIST,
    MAX_PLANET_LEVEL,
    PLANETS_PER_PLAYER,
)
from .npc_players import (
    NPC_PLAYERS,
    NPCPlayer,
    defender_module_bonus,
    defender_module_names,
    defender_name,
    is_reserved_planet_name,
    is_reserved_ship_name,
)
from .economy import apply_ship_upgrade, battery_capacity
from .galaxy_layout import _hash01, distance, edge_weight, node_positions
from .planets import calculate_level
from repositories.space_nodes import load_node_positions

logger = logging.getLogger(__name__)

# Reserved planet/ship name helpers and defender_name are re-exported from game/npc_players (the
# regexes scan every NPC), so call sites importing them from here are unchanged.


def _add_edge(db, a_id: int, b_id: int, weight: int) -> None:
    """Add an undirected edge (node_a_id < node_b_id) with the given weight."""
    if a_id == b_id:
        return
    a, b = (a_id, b_id) if a_id < b_id else (b_id, a_id)
    db.add(NodeConnection(node_a_id=a, node_b_id=b, weight=max(1, weight)))


def _wire_new_node(db, node: SpaceNode) -> None:
    """Link a freshly created node to a random 1..BRIDGE_NEIGHBORS_MAX of its nearest neighbours
    IN SPACE, always including the single nearest so the node joins the connected graph (every node
    attaches to an earlier one, so the graph stays connected). Edge weights scale with the drawn
    distance, so the map matches the travel graph.

    Neighbours are found with a bounding-box query on the stored x/y (the ix_space_nodes_xy index),
    not an id window: positions are stored now, so the true spatial neighbours are whatever sits near
    this node regardless of id. The box starts a few × MIN_DIST wide and DOUBLES until it contains
    enough candidates, so a node in a sparse region still finds (and connects to) its nearest — no
    full-table read per node."""
    if node.x is None or node.y is None:
        return
    md = GALAXY_MIN_NODE_DIST
    rows = []
    R = md * 4.0
    for _ in range(8):
        rows = db.query(SpaceNode.id, SpaceNode.x, SpaceNode.y).filter(
            SpaceNode.id != node.id,
            SpaceNode.x.isnot(None),
            SpaceNode.x >= node.x - R, SpaceNode.x <= node.x + R,
            SpaceNode.y >= node.y - R, SpaceNode.y <= node.y + R,
        ).all()
        if len(rows) >= BRIDGE_NEIGHBORS_MAX:
            break
        R *= 2.0
    if not rows:
        return  # very first node of the galaxy: nothing to link to yet
    rows.sort(key=lambda r: (r[1] - node.x) ** 2 + (r[2] - node.y) ** 2)  # nearest first
    k = random.randint(BRIDGE_NEIGHBORS_MIN, min(BRIDGE_NEIGHBORS_MAX, len(rows)))
    own = (node.x, node.y)
    for (pid, px, py) in rows[:k]:  # always includes the single nearest
        _add_edge(db, node.id, pid, edge_weight(own, (px, py), node.id, pid))


# ── Whole-galaxy rebuild (shared by tools/rewire_galaxy.py and the reposition migration) ──────────
# These rebuild the ENTIRE galaxy in place — used to migrate an existing galaxy onto the current layout
# (e.g. after the layout formula changes), preserving every node id / planet / ownership.

def _deterministic_k(node_id: int) -> int:
    """Reproducible link count in [MIN, MAX] for a node, so re-runs rebuild the same graph."""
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


def build_galaxy_edges(db, node_ids):
    """Edge set following the stored positions: each node links to its _deterministic_k nearest
    neighbours IN SPACE, plus an MST over the positions for guaranteed connectivity. Returns
    [(a, b, weight)] with a < b. Weights scale with the drawn distance (edge_weight)."""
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


def galaxy_graph_connected(node_ids, edges) -> bool:
    """BFS over the (a, b) edges; True if every node in node_ids is reachable from one root."""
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


def apply_galaxy_edges(db, edges) -> int:
    """Replace EVERY NodeConnection with `edges`, and snap in-flight ships (their routes reference the
    dropped edges). Returns the number of ships snapped."""
    db.query(NodeConnection).delete(synchronize_session=False)
    for a, b, w in edges:
        db.add(NodeConnection(node_a_id=a, node_b_id=b, weight=max(1, w)))
    return db.query(Ship).filter(Ship.arrival_epoch_seconds != 0).update(
        {
            Ship.arrival_epoch_seconds: 0,
            Ship.departure_epoch_seconds: 0,
            Ship.final_arrival_epoch_seconds: 0,
            Ship.next_hop_node_id: None,
        },
        synchronize_session=False,
    )


def reposition_all_nodes(db) -> int:
    """Re-place EVERY existing node with the incremental collision-free placement (_place_new_node), in
    id order — so an existing galaxy adopts the current layout exactly as a fresh build would, while
    keeping every node id / planet / ownership. Clears x/y first, then each node is placed against the
    already-repositioned lower-id nodes (the same growing-frontier process as live registration). HEAVY:
    one bbox query per node. Returns the node count."""
    db.execute(text("UPDATE space_nodes SET x = NULL, y = NULL"))
    ids = [r[0] for r in db.query(SpaceNode.id).order_by(SpaceNode.id.asc()).all()]
    for nid in ids:
        x, y = _place_new_node(db, nid)
        db.execute(text("UPDATE space_nodes SET x = :x, y = :y WHERE id = :id"), {"x": x, "y": y, "id": nid})
    return len(ids)


# Node ids drive the map position (r = sqrt(id) in game/galaxy_layout.py), so they must stay packed
# from 1: a node minted with an id far above the live maximum renders OUTSIDE the disk, joined to
# the rim by a single long edge. The autoincrement sequence can't guarantee that — it never rolls
# back, so deletes and aborted inserts leave it pointing well past MAX(id). We assign ids ourselves
# as MAX(id)+1 under a transaction-scoped advisory lock (so concurrent minters can't grab the same
# id); after a delete the next id refills the freed top of the range, and an aborted transaction
# frees its id again (the lock is held to commit), keeping the id space dense so no node ever lands
# off the disk.
_NODE_ALLOC_LOCK = 0x42414C4C  # arbitrary key ("BALL") for pg_advisory_xact_lock


def _place_new_node(db, node_id: int) -> tuple[float, float]:
    """Pick a collision-free stored position for a freshly minted node — incremental Poisson-disk
    placement. Seed from the arm formula, find the TRUE spatial neighbours via the stored x/y (a
    bounding box around the seed, NOT an id window: the formula jitter can drop a node next to one far
    away in id, which an id-window would miss). Then (1) repel the seed away from any overlapping
    neighbour — cheap and enough at the sparse rim — and (2) if it is still crowded (squeezed in a narrow
    gap where repulsion just balances between two close nodes), do a Bridson-style rejection: search
    outward on a golden-angle spiral for a spot that is ≥ GALAXY_MIN_NODE_DIST from ALL neighbours.
    Existing nodes never move, so the galaxy stays collision-free at every insertion with no global relax."""
    md = GALAXY_MIN_NODE_DIST
    md2 = md * md
    seed_x, seed_y = node_positions([node_id])[node_id]
    sx, sy = seed_x, seed_y
    # Window wide enough that any node within md of a candidate in the search zone (≤ md*5 from the seed)
    # is included, so the free-check below is complete. Uses ix_space_nodes_xy → cheap range scan.
    R = md * 6.0
    pts = db.query(SpaceNode.x, SpaceNode.y).filter(
        SpaceNode.id != node_id,
        SpaceNode.x.isnot(None),
        SpaceNode.x >= seed_x - R, SpaceNode.x <= seed_x + R,
        SpaceNode.y >= seed_y - R, SpaceNode.y <= seed_y + R,
    ).all()
    if not pts:
        return sx, sy
    # (1) Repulsion: nudge away from overlapping neighbours.
    for _ in range(60):
        moved = False
        for (px, py) in pts:
            dx, dy = sx - px, sy - py
            d2 = dx * dx + dy * dy
            if d2 <= 1e-9:
                sx += md  # exactly coincident (rare): deterministic offset, resolved next pass
                moved = True
            elif d2 < md2:
                d = math.sqrt(d2)
                push = md - d
                sx += dx / d * push
                sy += dy / d * push
                moved = True
        if not moved:
            break

    def _free(cx, cy):
        return all((cx - px) * (cx - px) + (cy - py) * (cy - py) >= md2 for (px, py) in pts)

    # (2) Bridson rejection: if repulsion left a neighbour < md (a narrow gap), spiral outward from the
    # seed for a genuinely free spot. Golden-angle sunflower so candidates spread evenly; radius capped
    # at md*5 to stay inside the fetched window (so _free sees every relevant neighbour).
    if not _free(sx, sy):
        GA = 2.399963229728653
        for i in range(1, 130):
            rr = md * 0.5 * math.sqrt(i)  # dense sunflower sampling; reaches md*5 at i≈100
            if rr > md * 5.0:
                break
            ang = i * GA
            cx = seed_x + rr * math.cos(ang)
            cy = seed_y + rr * math.sin(ang)
            if _free(cx, cy):
                sx, sy = cx, cy
                break

    # (3) Grow the disk: if the whole local window is saturated (no free spot near the seed — the
    # growth frontier is full at this radius), march radially OUTWARD (away from the galaxy centre,
    # keeping the arm angle) into the empty space beyond the current rim until ≥ md from all neighbours.
    # New ids sit on the frontier, so a few steps reach open space; the galaxy just grows a touch larger
    # rather than accepting an overlap. Re-fetches a small local window each step (it leaves the seed box).
    if not _free(sx, sy):
        rlen = math.hypot(seed_x, seed_y) or 1.0
        ux, uy = seed_x / rlen, seed_y / rlen
        cx, cy = seed_x, seed_y
        win = md * 2.5
        for _ in range(500):
            cx += ux * (md * 0.5)
            cy += uy * (md * 0.5)
            local = db.query(SpaceNode.x, SpaceNode.y).filter(
                SpaceNode.id != node_id,
                SpaceNode.x.isnot(None),
                SpaceNode.x >= cx - win, SpaceNode.x <= cx + win,
                SpaceNode.y >= cy - win, SpaceNode.y <= cy + win,
            ).all()
            if all((cx - x) * (cx - x) + (cy - y) * (cy - y) >= md2 for (x, y) in local):
                sx, sy = cx, cy
                break
    return sx, sy


def _allocate_node(db, name: str) -> SpaceNode:
    """Create a planet SpaceNode with the next dense id (MAX(id)+1) instead of the autoincrement
    sequence, and a stored, collision-free map position (see _place_new_node)."""
    db.execute(text("SELECT pg_advisory_xact_lock(:k)"), {"k": _NODE_ALLOC_LOCK})
    next_id = db.execute(text("SELECT COALESCE(MAX(id), 0) + 1 FROM space_nodes")).scalar()
    x, y = _place_new_node(db, next_id)
    node = SpaceNode(id=next_id, type="planet", name=name, x=x, y=y)
    db.add(node)
    db.flush()
    return node


def seed_neutral_planet(db, node) -> Planet:
    """Build an unclaimed neutral planet on an existing (already-wired) node and add it to the
    session. Shared by generate_planet (which first mints the node) and the orphan-node repair
    migration (which re-seeds nodes left planet-less by a planet deletion)."""
    now = int(time.time())
    atm  = random.choice([0, 100])
    temp = random.choice([0, 100])
    planet = Planet(
        node_id=node.id,
        owner_id=None,
        start_atmosphere=atm,
        start_temperature=temp,
        atmosphere=atm,
        temperature=temp,
        level=calculate_level(atm, temp),
        stability=0,
        grass=0,
        plants=0,
        trees=0,
        herbivores=0,
        carnivores=0,
        last_mine_check=0,
        last_decay_check=now,
        grass_names=[],
        plant_names=[],
        tree_names=[],
        herbivore_names=[],
        carnivore_names=[],
        hue=random.randint(0, 359),
        ball_color=random.choices(BALL_COLORS, weights=BALL_COLOR_WEIGHTS, k=1)[0],
    )
    db.add(planet)
    db.flush()
    return planet


def generate_planet(db) -> Planet:
    """Generate a new unclaimed neutral planet and wire it into the graph."""
    node = _allocate_node(db, "")
    planet = seed_neutral_planet(db, node)
    _wire_new_node(db, node)
    logger.info("Generated planet (node %d)", node.id)
    return planet


def ensure_planets_available(db=None, min_unassigned: int = 5) -> bool:
    """Generate planets until at least min_unassigned are unclaimed.
    Returns True if it generated at least one planet."""
    if db is None:
        from database import get_db
        with get_db() as owned_db:
            return ensure_planets_available(owned_db, min_unassigned)
    count = db.query(Planet).filter(
        Planet.owner_id.is_(None),
        Planet.tutorial_owner_id.is_(None),
    ).count()
    created = False
    while count < min_unassigned:
        generate_planet(db)
        count += 1
        created = True
    return created


def free_planet_target(db) -> int:
    """Minimum number of unclaimed neutral planets to keep available for colonization:
    PLANETS_PER_PLAYER per registered human player (NPC players are excluded), with a floor of
    PLANETS_PER_PLAYER so a fresh galaxy with no players still has a starter buffer."""
    # NPC players live in the negative id space; real players keep positive autoincrement ids.
    players = db.query(Player).filter(Player.id >= 0).count()
    return max(1, players) * PLANETS_PER_PLAYER


def ensure_free_planet_buffer(db=None) -> bool:
    """Top up the unclaimed pool to free_planet_target(db) so there are always at least
    PLANETS_PER_PLAYER colonizable planets per player. Returns True if it generated a planet."""
    if db is None:
        from database import get_db
        with get_db() as owned_db:
            return ensure_free_planet_buffer(owned_db)
    return ensure_planets_available(db, free_planet_target(db))


def _public_unassigned_count(db) -> int:
    """Number of public unclaimed planets available to hand out at registration."""
    return db.query(Planet).filter(
        Planet.owner_id.is_(None),
        Planet.tutorial_owner_id.is_(None),
    ).count()


def ensure_starter_planet_pair_available(db=None) -> bool:
    """Ensure at least two public unclaimed planets exist for registration (capital + tutorial
    colony). Returns True if it generated at least one planet."""
    if db is None:
        from database import get_db
        with get_db() as owned_db:
            return ensure_starter_planet_pair_available(owned_db)

    free = _public_unassigned_count(db)
    created = False
    while free < 2:
        generate_planet(db)
        free += 1
        created = True
    return created


# Each NPC planet is guarded by a defender ship parked in its orbit; a defender ship in orbit
# blocks conquest/terraforming/bio until it is destroyed in a duel (see
# api/services/planet_action_service.py). The eight module slots point at shared NPC catalog rows
# (one set per NPC, named "<prefix> Weapon" etc.), the same way every starter ship shares the
# base modules.


def _npc_defender_modules(db, npc_player: NPCPlayer) -> dict:
    """Fetch the shared defender modules for this NPC in one query, creating any missing at their
    configured bonus (the NPC's combat bonus, or its per-slot override for the weak slots). Shared
    global catalog rows (owner_id=None), so they are made at most once."""
    names = defender_module_names(npc_player)
    existing = {
        item.name: item
        for item in db.query(ItemCatalog).filter(ItemCatalog.name.in_(names.values())).all()
    }
    modules = {}
    for slot, name in names.items():
        item = existing.get(name)
        if item is None:
            item = ItemCatalog(name=name, type="module", ship_slot=slot,
                               bonus=defender_module_bonus(npc_player, slot), cost=0, owner_id=None)
            db.add(item)
            db.flush()
        modules[slot] = item
    return modules


def _make_maxed_ship(npc_player: NPCPlayer, npc_id: int, node_id: int, name: str, modules: dict, now: int) -> Ship:
    """Build a defender ship parked on the planet node: every slot equipped from the NPC's shared
    modules (combat slots maxed, no cloaking slot) and the hull raised to the NPC's defender level
    (one above the player cap) through the canonical upgrade scaling, so its hull/HP and hold
    out-scale any player ship. Full battery, defensive stance."""
    ship = Ship(
        owner_id=npc_id,
        name=name,
        level=1,
        hull=1000,
        hp=1000,
        hold=20000,
        current_node_id=node_id,
        weapon_id=modules["weapon"].id,
        shields_id=modules["shields"].id,
        engine_id=modules["engine"].id,
        sensors_id=modules["sensors"].id,
        terraform_id=modules["terraform"].id,
        generator_id=modules["generator"].id,
        battery_id=modules["battery"].id,
        energy=battery_capacity(modules["battery"]),
        last_energy_check=now,
        stance="defensive",
    )
    while ship.level < npc_player.defender_level:
        apply_ship_upgrade(ship)
    return ship


def _seed_npc_defenders(db, npc_player: NPCPlayer, npc: Player, now: int) -> int:
    """Give every planet this NPC owns that lacks a live defender a maxed defender ship parked in
    its orbit, subject to the respawn cooldown. A planet whose node already hosts one of the NPC's
    ships is skipped; a planet whose defender was destroyed less than the NPC's respawn window ago
    is left for a later tick. Seeding a defender clears the planet's death marker. Defender names
    are the reserved defender_name(npc_player, node_id) (e.g. 'Doronzo Sentinel #42'), a namespace
    players cannot take, so they never collide. Idempotent. Returns the number of defenders added."""
    modules = _npc_defender_modules(db, npc_player)
    defended_node_ids = {
        nid
        for (nid,) in db.query(Ship.current_node_id)
        .filter(Ship.owner_id == npc.id, Ship.current_node_id.isnot(None))
        .all()
    }
    planets = db.query(Planet).filter(Planet.owner_id == npc.id).all()
    added = 0
    for planet in planets:
        if planet.node_id in defended_node_ids:
            continue
        died = planet.doronzo_defender_died_at
        if died is not None and now - died < npc_player.respawn_seconds:
            continue  # still cooling down from its last death
        db.add(_make_maxed_ship(npc_player, npc.id, planet.node_id,
                                defender_name(npc_player, planet.node_id), modules, now))
        planet.doronzo_defender_died_at = None
        added += 1
    db.flush()
    return added


def npc_player_row(db, npc_player: NPCPlayer) -> Player | None:
    """The Player row backing this NPC, or None if it has not been minted yet."""
    return db.query(Player).filter(Player.username == npc_player.username).first()


def respawn_npc_defenders(db, now: int | None = None) -> int:
    """Re-seed every NPC's defenders whose respawn cooldown has elapsed (for the background tick).
    A thin wrapper over the cooldown-aware seeder; returns the total number respawned."""
    now = int(time.time()) if now is None else now
    total = 0
    for npc_player in NPC_PLAYERS:
        npc = npc_player_row(db, npc_player)
        if npc is not None:
            total += _seed_npc_defenders(db, npc_player, npc, now)
    return total


def ensure_npc_player(db, npc_player: NPCPlayer) -> Player:
    """Ensure one NPC's Player row exists and that each planet it still owns has a maxed defender
    ship in orbit. NPC planets are not seeded or replenished, so this only mints the NPC on a fresh
    database and respawns defenders for whatever planets it currently holds. Idempotent."""
    npc = npc_player_row(db, npc_player)
    if npc is None:
        # NPCs live in the negative id space (real players keep their positive autoincrement ids);
        # the id is fixed in the NPC config. combat_unlocked=True: a hostile NPC, never
        # novice-protected.
        npc = Player(id=npc_player.npc_id, username=npc_player.username, is_owner=False,
                     is_admin=False, combat_unlocked=True)
        db.add(npc)
        db.flush()

    defenders_added = _seed_npc_defenders(db, npc_player, npc, int(time.time()))
    if defenders_added:
        logger.info("Respawned %d %s defender ships", defenders_added, npc_player.username)
    return npc


def ensure_npc_players(db=None) -> None:
    """Ensure every registered NPC's Player row exists and its planets are garrisoned. Idempotent;
    runs at startup (api/main.py)."""
    if db is None:
        from database import get_db
        with get_db() as owned_db:
            return ensure_npc_players(owned_db)
    for npc_player in NPC_PLAYERS:
        ensure_npc_player(db, npc_player)


def pick_unassigned_planet(db) -> "Planet | None":
    """Return a random unclaimed planet with a row-level lock, or None if none exist."""
    candidates = (
        db.query(Planet)
        .filter(
            Planet.owner_id.is_(None),
            Planet.tutorial_owner_id.is_(None),
        )
        .with_for_update(skip_locked=True)
        .all()
    )
    return random.choice(candidates) if candidates else None


# How many of the lightest free-free edges to consider as starter pairs before falling back to
# growing a fresh pair. The cheapest is normally lockable; this caps work under heavy contention.
_STARTER_PAIR_EDGE_CANDIDATES = 16

# When no adjacent free pair exists we grow the colony by minting fresh nodes. The per-id jitter is
# proportional to the radius, so an id-neighbor is not reliably the spatial nearest at the outer rim
# (where fresh ids land); we mint this many candidates and use the one closest to the anchor, which
# keeps the capital->colony hop as short as the layout allows. Unused candidates become ordinary
# public planets that refill the free pool (so later registrations can reuse an adjacent pair).
_COLONY_MINT_CANDIDATES = 12


def pick_starter_planet_pair(db) -> "tuple[Planet, Planet] | None":
    """Lock and return two public unclaimed planets for registration.

    Registration consumes a double slot: one planet becomes the capital, the other is reserved
    as that player's private tutorial colony. The pair must be joined by a real edge so the
    tutorial's first voyage is a single short hop; if the free pool has no adjacent pair this
    returns None and the caller mints a guaranteed-adjacent fresh pair (grow_and_pick_starter_pair)
    rather than handing out two far-apart planets. Only the two returned planets are locked
    (FOR UPDATE SKIP LOCKED), so concurrent registrations don't serialize on the whole free set.
    """
    # Lightest (shortest-hop) edges joining two public unclaimed planets, found entirely DB-side by
    # joining a free Planet onto each endpoint — instead of pulling EVERY free node id into Python and
    # passing them as a giant IN(...) list, which grew with the free pool (PLANETS_PER_PLAYER per
    # player) and dominated registration time. Capped by LIMIT, so the capital + tutorial colony land
    # a single nearest-neighbor hop apart and the query stays bounded no matter how big the galaxy is.
    free_a = aliased(Planet)
    free_b = aliased(Planet)
    candidate_pairs = [
        (a, b)
        for (a, b) in db.query(NodeConnection.node_a_id, NodeConnection.node_b_id)
        .join(free_a, free_a.node_id == NodeConnection.node_a_id)
        .join(free_b, free_b.node_id == NodeConnection.node_b_id)
        .filter(
            free_a.owner_id.is_(None), free_a.tutorial_owner_id.is_(None),
            free_b.owner_id.is_(None), free_b.tutorial_owner_id.is_(None),
        )
        .order_by(NodeConnection.weight.asc())
        .limit(_STARTER_PAIR_EDGE_CANDIDATES)
        .all()
    ]
    # No adjacent free pair: let the caller mint a guaranteed-adjacent fresh pair instead of
    # handing out two far-apart planets (which would put the colony across the galaxy).
    if not candidate_pairs:
        return None

    # Lock only the two planets of a candidate pair; if a concurrent registration grabbed one,
    # try the next-lightest pair rather than serializing on the whole free set.
    for a_node, b_node in candidate_pairs:
        locked = (
            db.query(Planet)
            .filter(
                Planet.node_id.in_((a_node, b_node)),
                Planet.owner_id.is_(None),
                Planet.tutorial_owner_id.is_(None),
            )
            .with_for_update(skip_locked=True)
            .all()
        )
        if len(locked) == 2:
            random.shuffle(locked)
            return locked[0], locked[1]
    return None


def _connect_nodes(db, a_id: int, b_id: int, weight: int) -> None:
    """Add an undirected edge unless the two nodes are already connected."""
    if a_id == b_id:
        return
    lo, hi = (a_id, b_id) if a_id < b_id else (b_id, a_id)
    if db.get(NodeConnection, (lo, hi)) is None:
        db.add(NodeConnection(node_a_id=lo, node_b_id=hi, weight=max(1, weight)))


def grow_and_pick_starter_pair(db) -> "tuple[Planet, Planet]":
    """Mint a fresh capital + colony one short hop apart, used when the free pool has no adjacent
    pair (so the starter colony is never placed across the galaxy regardless of how many neutral
    planets players have claimed).

    A node's position is a pure function of its id, but the per-id jitter is proportional to the
    radius, so an id-neighbor is NOT reliably the spatial nearest at the galaxy's outer rim (where
    fresh ids are minted). We therefore mint a small batch of candidates and use the one spatially
    closest to the anchor as the mate, keeping the capital->colony hop as short as the layout
    allows. The unused candidates become ordinary public planets that top up the free pool, and a
    direct edge to the mate is guaranteed below. Both planets are created in this session, so they
    are immediately usable without contending for row locks.
    """
    anchor = generate_planet(db)
    minted = [generate_planet(db) for _ in range(_COLONY_MINT_CANDIDATES)]
    pos = load_node_positions(db, [anchor.node_id, *(p.node_id for p in minted)])
    mate = min(minted, key=lambda p: distance(pos[anchor.node_id], pos[p.node_id]))
    _connect_nodes(
        db, anchor.node_id, mate.node_id,
        edge_weight(pos[anchor.node_id], pos[mate.node_id], anchor.node_id, mate.node_id),
    )
    return anchor, mate


def grow_colony_adjacent_to(db, anchor_node_id: int) -> Planet:
    """Mint a fresh public planet spatially adjacent to an existing node and connect them with the
    normal geometric edge weight. Used when no free planet is a graph-neighbor of a player's
    capital, so the tutorial colony is never placed across the galaxy regardless of how many
    neutral planets have been claimed.

    Mirrors grow_and_pick_starter_pair but anchors to an already-existing node instead of minting
    the anchor too: the per-id jitter is proportional to the radius, so an id-neighbor is not
    reliably the spatial nearest. We mint a small batch of candidates and use the one spatially
    closest to the anchor; the unused candidates top up the free pool, and a direct edge is
    guaranteed.
    """
    minted = [generate_planet(db) for _ in range(_COLONY_MINT_CANDIDATES)]
    pos = load_node_positions(db, [anchor_node_id, *(p.node_id for p in minted)])
    mate = min(minted, key=lambda p: distance(pos[anchor_node_id], pos[p.node_id]))
    _connect_nodes(
        db, anchor_node_id, mate.node_id,
        edge_weight(pos[anchor_node_id], pos[mate.node_id], anchor_node_id, mate.node_id),
    )
    return mate
