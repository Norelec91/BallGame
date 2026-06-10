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

import logging
import random
import time

from sqlalchemy import text

from models import ItemCatalog, NodeConnection, Planet, Player, Ship, SpaceNode

from .biology import sync_names
from .constants import (
    BALL_COLORS,
    BALL_COLOR_WEIGHTS,
    BRIDGE_NEIGHBORS_MAX,
    BRIDGE_NEIGHBORS_MIN,
    MAX_PLANET_LEVEL,
    PLANETS_PER_PLAYER,
)
from .factions import (
    DORONZO,
    FACTIONS,
    Faction,
    defender_module_bonus,
    defender_module_names,
    defender_name,
    is_reserved_planet_name,
    is_reserved_ship_name,
)
from .economy import apply_ship_upgrade, battery_capacity
from .galaxy_layout import distance, edge_weight, nearest_nodes, node_positions
from .planets import calculate_level

logger = logging.getLogger(__name__)

# Backwards-compatible alias for the Doronzo NPC username; identity now flows through the faction
# registry (game/factions.py). Reserved planet/ship name helpers and defender_name are re-exported
# from there (the regexes scan every faction), so call sites importing them from here are unchanged.
DORONZO_EMPIRE_USERNAME = DORONZO.username


def _add_edge(db, a_id: int, b_id: int, weight: int) -> None:
    """Add an undirected edge (node_a_id < node_b_id) with the given weight."""
    if a_id == b_id:
        return
    a, b = (a_id, b_id) if a_id < b_id else (b_id, a_id)
    db.add(NodeConnection(node_a_id=a, node_b_id=b, weight=max(1, weight)))


def _wire_new_node(db, node: SpaceNode) -> None:
    """Link a freshly created node to a random 1..BRIDGE_NEIGHBORS_MAX of its nearest neighbors
    IN SPACE, always including the single nearest so the node joins the connected graph. Edge
    weights scale with the drawn distance, so the map matches the travel graph."""
    existing = [r[0] for r in db.query(SpaceNode.id).filter(SpaceNode.id != node.id).all()]
    if not existing:
        return  # very first node of the galaxy: nothing to link to yet
    pos = node_positions([node.id, *existing])
    candidates = nearest_nodes(pos, node.id, BRIDGE_NEIGHBORS_MAX, candidates=existing)
    k = random.randint(BRIDGE_NEIGHBORS_MIN, min(BRIDGE_NEIGHBORS_MAX, len(candidates)))
    peers = candidates[:k]  # sorted nearest-first, so peers always includes the nearest node
    for pid in peers:
        _add_edge(db, node.id, pid, edge_weight(pos[node.id], pos[pid], node.id, pid))


# Node ids drive the map position (r = sqrt(id) in game/galaxy_layout.py), so they must stay packed
# from 1: a node minted with an id far above the live maximum renders OUTSIDE the disk, joined to
# the rim by a single long edge. The autoincrement sequence can't guarantee that — it never rolls
# back, so deletes and aborted inserts leave it pointing well past MAX(id). We assign ids ourselves
# as MAX(id)+1 under a transaction-scoped advisory lock (so concurrent minters can't grab the same
# id); after a delete the next id refills the freed top of the range, and an aborted transaction
# frees its id again (the lock is held to commit), keeping the id space dense so no node ever lands
# off the disk.
_NODE_ALLOC_LOCK = 0x42414C4C  # arbitrary key ("BALL") for pg_advisory_xact_lock


def _allocate_node(db, name: str) -> SpaceNode:
    """Create a planet SpaceNode with the next dense id (MAX(id)+1) instead of the autoincrement
    sequence, so its map position never lands outside the spiral disk (see note above)."""
    db.execute(text("SELECT pg_advisory_xact_lock(:k)"), {"k": _NODE_ALLOC_LOCK})
    next_id = db.execute(text("SELECT COALESCE(MAX(id), 0) + 1 FROM space_nodes")).scalar()
    node = SpaceNode(id=next_id, type="planet", name=name)
    db.add(node)
    db.flush()
    return node


def generate_planet(db) -> Planet:
    """Generate a new unclaimed neutral planet and wire it into the graph."""
    now = int(time.time())
    node = _allocate_node(db, "")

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
        hue2=random.randint(0, 359),
        hue3=random.randint(0, 359),
        ball_color=random.choices(BALL_COLORS, weights=BALL_COLOR_WEIGHTS, k=1)[0],
    )
    db.add(planet)
    db.flush()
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
    PLANETS_PER_PLAYER per registered human player (faction NPCs are excluded), with a floor of
    PLANETS_PER_PLAYER so a fresh galaxy with no players still has a starter buffer."""
    # Faction NPCs live in the negative id space; real players keep positive autoincrement ids.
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


# Each faction planet is guarded by a defender ship parked in its orbit; a defender ship in orbit
# blocks conquest/terraforming/bio until it is destroyed in a duel (see
# api/services/planet_action_service.py). The eight module slots point at shared NPC catalog rows
# (one set per faction, named "<prefix> Weapon" etc.), the same way every starter ship shares the
# base modules.


def _faction_defender_modules(db, faction: Faction) -> dict:
    """Fetch the shared defender modules for this faction in one query, creating any missing at
    their configured bonus (the faction's combat bonus, or its per-slot override for the weak
    slots). Shared global catalog rows (owner_id=None), so they are made at most once."""
    names = defender_module_names(faction)
    existing = {
        item.name: item
        for item in db.query(ItemCatalog).filter(ItemCatalog.name.in_(names.values())).all()
    }
    modules = {}
    for slot, name in names.items():
        item = existing.get(name)
        if item is None:
            item = ItemCatalog(name=name, type="module", ship_slot=slot,
                               bonus=defender_module_bonus(faction, slot), cost=0, owner_id=None)
            db.add(item)
            db.flush()
        modules[slot] = item
    return modules


def _make_maxed_ship(faction: Faction, npc_id: int, node_id: int, name: str, modules: dict, now: int) -> Ship:
    """Build a defender ship parked on the planet node: every slot equipped from the faction's
    shared modules (combat slots maxed, no cloaking slot) and the hull raised to the faction's
    defender level (one above the player cap) through the canonical upgrade scaling, so its hull/HP
    and hold out-scale any player ship. Full battery, defensive stance."""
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
    while ship.level < faction.defender_level:
        apply_ship_upgrade(ship)
    return ship


def _seed_faction_defenders(db, faction: Faction, npc: Player, now: int) -> int:
    """Give every planet this faction owns that lacks a live defender a maxed defender ship parked
    in its orbit, subject to the respawn cooldown. A planet whose node already hosts one of the
    faction's ships is skipped; a planet whose defender was destroyed less than the faction's respawn
    window ago is left for a later tick. Seeding a defender clears the planet's death marker. Defender
    names are the reserved defender_name(faction, node_id) (e.g. 'Doronzo Sentinel #42'), a namespace
    players cannot take, so they never collide. Idempotent. Returns the number of defenders added."""
    modules = _faction_defender_modules(db, faction)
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
        if died is not None and now - died < faction.respawn_seconds:
            continue  # still cooling down from its last death
        db.add(_make_maxed_ship(faction, npc.id, planet.node_id,
                                defender_name(faction, planet.node_id), modules, now))
        planet.doronzo_defender_died_at = None
        added += 1
    db.flush()
    return added


def faction_npc(db, faction: Faction) -> Player | None:
    """The Player row backing this faction's NPC, or None if it has not been minted yet."""
    return db.query(Player).filter(Player.username == faction.username).first()


def respawn_faction_defenders(db, now: int | None = None) -> int:
    """Re-seed every faction's defenders whose respawn cooldown has elapsed (for the background
    tick). A thin wrapper over the cooldown-aware seeder; returns the total number respawned."""
    now = int(time.time()) if now is None else now
    total = 0
    for faction in FACTIONS:
        npc = faction_npc(db, faction)
        if npc is not None:
            total += _seed_faction_defenders(db, faction, npc, now)
    return total


def ensure_faction(db, faction: Faction) -> Player:
    """Ensure one faction's NPC exists and that each planet it still owns has a maxed defender ship
    in orbit. Faction planets are not seeded or replenished, so this only mints the NPC on a fresh
    database and respawns defenders for whatever planets it currently holds. Idempotent."""
    npc = faction_npc(db, faction)
    if npc is None:
        # NPCs live in the negative id space (real players keep their positive autoincrement ids);
        # the id is fixed in the faction config. combat_unlocked=True: a hostile NPC, never
        # novice-protected.
        npc = Player(id=faction.npc_id, username=faction.username, is_owner=False,
                     is_admin=False, combat_unlocked=True)
        db.add(npc)
        db.flush()

    defenders_added = _seed_faction_defenders(db, faction, npc, int(time.time()))
    if defenders_added:
        logger.info("Respawned %d %s defender ships", defenders_added, faction.username)
    return npc


def ensure_factions(db=None) -> None:
    """Ensure every registered faction's NPC exists and its planets are garrisoned. Idempotent;
    runs at startup (api/main.py)."""
    if db is None:
        from database import get_db
        with get_db() as owned_db:
            return ensure_factions(owned_db)
    for faction in FACTIONS:
        ensure_faction(db, faction)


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
    free_nodes = {
        nid for (nid,) in db.query(Planet.node_id).filter(
            Planet.owner_id.is_(None),
            Planet.tutorial_owner_id.is_(None),
        )
    }
    if len(free_nodes) < 2:
        return None

    # Free planets joined by a real edge, lightest (shortest hop) first, so the capital and the
    # tutorial colony land a single nearest-neighbor hop apart on the map. Only the lightest few
    # are fetched: the cheapest edge is almost always lockable, and capping the result keeps this
    # bounded even if the free pool ever grows large (the IN scan rides the (node_a_id, node_b_id)
    # PK index, so it touches only free nodes' edges, not the whole connections table).
    candidate_pairs = [
        (a, b)
        for (a, b) in db.query(NodeConnection.node_a_id, NodeConnection.node_b_id)
        .filter(
            NodeConnection.node_a_id.in_(free_nodes),
            NodeConnection.node_b_id.in_(free_nodes),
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
    pos = node_positions([anchor.node_id, *(p.node_id for p in minted)])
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
    pos = node_positions([anchor_node_id, *(p.node_id for p in minted)])
    mate = min(minted, key=lambda p: distance(pos[anchor_node_id], pos[p.node_id]))
    _connect_nodes(
        db, anchor_node_id, mate.node_id,
        edge_weight(pos[anchor_node_id], pos[mate.node_id], anchor_node_id, mate.node_id),
    )
    return mate
