"""On-demand procedural galaxy generation.

The galaxy is a pure graph: nodes joined by weighted edges, with no coordinates and no clusters.
Each new node links to a random 1..BRIDGE_NEIGHBORS_MAX of its nearest neighbors IN SPACE on the
spiral-arm disk (always including the single nearest, so it joins the connected graph), and the
edge weights scale with the drawn distance (game/galaxy_layout.py), so the map a player sees
matches the travel graph. New neutral planets are minted on demand; ids grow outward.

The Doronzo Empire is a hostile NPC seeded at startup with DORONZO_PLANET_COUNT maxed planets;
they take the lowest node ids and form the galactic core. Doronzo planets are identified by their
owner (the NPC), not by any grouping.
"""

import logging
import random
import re
import time

from sqlalchemy import text

from models import ItemCatalog, NodeConnection, Planet, Player, Ship, SpaceNode

from .biology import sync_names
from .constants import (
    BALL_COLORS,
    BALL_COLOR_WEIGHTS,
    BRIDGE_NEIGHBORS_MAX,
    BRIDGE_NEIGHBORS_MIN,
    DORONZO_DEFENDER_COMBAT_BONUS,
    DORONZO_DEFENDER_RESPAWN_SECONDS,
    DORONZO_PLANET_COUNT,
    MAX_PLANET_LEVEL,
    MAX_SHIP_LEVEL,
)
from .economy import apply_ship_upgrade, battery_capacity
from .galaxy_layout import distance, edge_weight, nearest_nodes, node_positions
from .planets import calculate_level

logger = logging.getLogger(__name__)

DORONZO_EMPIRE_USERNAME = "Doronzo Empire"

# DORONZO-<n> names are reserved for the NPC core (the seeder owns this namespace): players cannot
# claim, rename, or register a planet to one of them.
_DORONZO_NAME_RE = re.compile(r"^DORONZO-\d+$", re.IGNORECASE)


def is_reserved_planet_name(name: str) -> bool:
    """True for names matching the reserved Doronzo core pattern (DORONZO-<n>)."""
    return bool(_DORONZO_NAME_RE.match((name or "").strip()))


# Defender ships are named "<DORONZO-n> Sentinel" after the planet they guard, and that pattern is
# reserved the same way as the DORONZO-<n> planet names: players cannot rename a ship (nor admins
# create one) into the NPC's defender namespace, so the seeder can trust the name is free.
_DORONZO_DEFENDER_SUFFIX = "Sentinel"
_DORONZO_SHIP_NAME_RE = re.compile(rf"^DORONZO-\d+ {_DORONZO_DEFENDER_SUFFIX}$", re.IGNORECASE)


def doronzo_defender_name(node_name: str) -> str:
    """Name of the defender ship guarding the Doronzo planet at `node_name` (its node name)."""
    return f"{node_name} {_DORONZO_DEFENDER_SUFFIX}"


def is_reserved_ship_name(name: str) -> bool:
    """True for names matching the reserved Doronzo defender pattern (DORONZO-<n> Sentinel)."""
    return bool(_DORONZO_SHIP_NAME_RE.match((name or "").strip()))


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


def _maxed_bio_names(prefix: str) -> list[str]:
    names: list[str] = []
    sync_names(names, MAX_PLANET_LEVEL, prefix)
    return names


def _make_maxed_planet(node_id: int, owner_id: int, now: int) -> Planet:
    """Build a planet owned by an NPC at the maximum level, stability, and fauna."""
    return Planet(
        node_id=node_id,
        owner_id=owner_id,
        start_atmosphere=50,
        start_temperature=50,
        atmosphere=50,
        temperature=50,
        level=calculate_level(50, 50),
        stability=MAX_PLANET_LEVEL,
        grass=MAX_PLANET_LEVEL,
        plants=MAX_PLANET_LEVEL,
        trees=MAX_PLANET_LEVEL,
        herbivores=MAX_PLANET_LEVEL,
        carnivores=MAX_PLANET_LEVEL,
        # Seeded after reset_timestamps() at startup, so anchor the tick counters to
        # "now" to avoid a huge mining/decay backlog on the first tick.
        last_mine_check=now,
        last_decay_check=now,
        grass_names=_maxed_bio_names("Grass"),
        plant_names=_maxed_bio_names("Plant"),
        tree_names=_maxed_bio_names("Tree"),
        herbivore_names=_maxed_bio_names("Herbivore"),
        carnivore_names=_maxed_bio_names("Carnivore"),
        hue=random.randint(0, 359),
        hue2=random.randint(0, 359),
        hue3=random.randint(0, 359),
        ball_color=random.choices(BALL_COLORS, weights=BALL_COLOR_WEIGHTS, k=1)[0],
    )


def _next_doronzo_index(db) -> int:
    """Next free DORONZO-<n> suffix, derived from existing node names rather than the count of
    Doronzo-owned planets. A planet since conquered by a player keeps its DORONZO-<n> name while no
    longer counting as owned, so a count-based index would collide with it on the partial unique
    index over space_nodes.name. Scanning the names also steps past any player-made DORONZO-<n>."""
    max_idx = 0
    for (name,) in db.query(SpaceNode.name).filter(SpaceNode.name.like("DORONZO-%")).all():
        suffix = name[len("DORONZO-"):]
        if suffix.isdigit():
            max_idx = max(max_idx, int(suffix))
    return max_idx + 1


def _seed_doronzo_planets(db, npc: Player, now: int) -> int:
    """Create maxed planets owned by the Doronzo NPC up to DORONZO_PLANET_COUNT, wiring each new
    node to its nearest neighbors in space like any other node (seeded first at startup, so they
    take the lowest ids and form the dense galactic core). Each gets a fixed progressive name
    (DORONZO-1, DORONZO-2, ...) continuing past the highest existing DORONZO-<n>, so it never
    collides with a planet since conquered (which keeps its name). Idempotent: only the missing
    planets are created. Returns the number of planets added."""
    existing = db.query(Planet).filter(Planet.owner_id == npc.id).count()
    next_index = _next_doronzo_index(db)
    added = 0
    for _ in range(DORONZO_PLANET_COUNT - existing):
        node = _allocate_node(db, f"DORONZO-{next_index + added}")
        db.add(_make_maxed_planet(node.id, npc.id, now))
        db.flush()
        _wire_new_node(db, node)
        added += 1
    return added


# Each Doronzo planet is guarded by a defender ship parked in its orbit; a defender ship in orbit
# blocks conquest/terraforming/bio until it is destroyed in a duel (see
# api/services/planet_action_service.py). The eight module slots point at shared NPC catalog rows,
# the same way every starter ship shares the base modules.
DORONZO_DEFENDER_MODULES = {
    "weapon":    "Doronzo Weapon",
    "shields":   "Doronzo Shields",
    "engine":    "Doronzo Engine",
    "sensors":   "Doronzo Sensors",
    "terraform": "Doronzo Terraformer",
    "generator": "Doronzo Generator",
    "battery":   "Doronzo Battery",
}
# Combat slots are forged at DORONZO_DEFENDER_COMBAT_BONUS (one above the player ceiling); sensors
# give the Sentinel some watch (bonus 7). The cloaking slot is left empty entirely, so a Sentinel is
# always uncloaked and easy to detect — it can scout but can never hide from or ambush a player.
DORONZO_DEFENDER_MODULE_BONUSES = {"sensors": 7}


def _doronzo_defender_modules(db) -> dict:
    """Fetch the shared Doronzo defender modules in one query, creating any missing at their
    configured bonus (DORONZO_DEFENDER_COMBAT_BONUS, or DORONZO_DEFENDER_MODULE_BONUSES for the weak
    slots). Shared global catalog rows (owner_id=None), so they are made at most once."""
    existing = {
        item.name: item
        for item in db.query(ItemCatalog).filter(
            ItemCatalog.name.in_(DORONZO_DEFENDER_MODULES.values())
        ).all()
    }
    modules = {}
    for slot, name in DORONZO_DEFENDER_MODULES.items():
        item = existing.get(name)
        if item is None:
            bonus = DORONZO_DEFENDER_MODULE_BONUSES.get(slot, DORONZO_DEFENDER_COMBAT_BONUS)
            item = ItemCatalog(name=name, type="module", ship_slot=slot,
                               bonus=bonus, cost=0, owner_id=None)
            db.add(item)
            db.flush()
        modules[slot] = item
    return modules


def _make_maxed_ship(npc_id: int, node_id: int, name: str, modules: dict, now: int) -> Ship:
    """Build a defender ship parked on the planet node: every slot equipped from the shared Doronzo
    modules (combat slots maxed, sensors 7, no cloaking slot) and the hull raised to MAX_SHIP_LEVEL through
    the canonical upgrade scaling (so hull/HP and hold match a player-upgraded ship), full battery,
    defensive stance."""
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
    while ship.level < MAX_SHIP_LEVEL:
        apply_ship_upgrade(ship)
    return ship


def _seed_doronzo_defenders(db, npc: Player, now: int) -> int:
    """Give every Doronzo planet that lacks a live defender a maxed defender ship parked in its
    orbit, subject to the respawn cooldown. A planet whose node already hosts a Doronzo ship is
    skipped; a planet whose defender was destroyed less than DORONZO_DEFENDER_RESPAWN_SECONDS ago is
    left for a later tick. Seeding a defender clears the planet's death marker. Defender names are
    the reserved doronzo_defender_name(node) (e.g. 'DORONZO-1 Sentinel'), a namespace players cannot
    take, so they never collide. Idempotent. Returns the number of defenders added."""
    modules = _doronzo_defender_modules(db)
    defended_node_ids = {
        nid
        for (nid,) in db.query(Ship.current_node_id)
        .filter(Ship.owner_id == npc.id, Ship.current_node_id.isnot(None))
        .all()
    }
    rows = (
        db.query(Planet, SpaceNode.name)
        .join(SpaceNode, Planet.node_id == SpaceNode.id)
        .filter(Planet.owner_id == npc.id)
        .all()
    )
    added = 0
    for planet, node_name in rows:
        if planet.node_id in defended_node_ids:
            continue
        died = planet.doronzo_defender_died_at
        if died is not None and now - died < DORONZO_DEFENDER_RESPAWN_SECONDS:
            continue  # still cooling down from its last death
        db.add(_make_maxed_ship(npc.id, planet.node_id, doronzo_defender_name(node_name), modules, now))
        planet.doronzo_defender_died_at = None
        added += 1
    db.flush()
    return added


def respawn_doronzo_defenders(db, now: int | None = None) -> int:
    """Re-seed Doronzo defenders whose respawn cooldown has elapsed (for the background tick).
    A thin wrapper over the cooldown-aware seeder; returns the number respawned."""
    now = int(time.time()) if now is None else now
    npc = db.query(Player).filter(Player.username == DORONZO_EMPIRE_USERNAME).first()
    if npc is None:
        return 0
    return _seed_doronzo_defenders(db, npc, now)


def ensure_doronzo_empire(db=None) -> Player:
    """Ensure the Doronzo Empire NPC exists, owns DORONZO_PLANET_COUNT maxed planets, and that each
    of those planets has a maxed defender ship in orbit. Idempotent: only the missing planets and
    defenders are created."""
    if db is None:
        from database import get_db
        with get_db() as owned_db:
            return ensure_doronzo_empire(owned_db)

    npc = db.query(Player).filter(Player.username == DORONZO_EMPIRE_USERNAME).first()
    if npc is None:
        # combat_unlocked=True: the Doronzo Empire is a hostile NPC, never novice-protected.
        npc = Player(username=DORONZO_EMPIRE_USERNAME, is_owner=False, is_admin=False,
                     combat_unlocked=True)
        db.add(npc)
        db.flush()

    now = int(time.time())
    planets_added = _seed_doronzo_planets(db, npc, now)
    defenders_added = _seed_doronzo_defenders(db, npc, now)
    if planets_added or defenders_added:
        logger.info("Seeded Doronzo Empire with %d maxed planets and %d defender ships",
                    planets_added, defenders_added)
    return npc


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
