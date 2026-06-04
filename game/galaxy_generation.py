"""On-demand procedural galaxy generation.

The galaxy is a pure graph: nodes joined by weighted edges, with no coordinates.
Each node carries a `cluster` group id. Edges inside a cluster are cheap (fast
travel); bridges between clusters are expensive (slow travel). The visual map
layout is computed from the edges on the client, not from stored positions.

Two kinds of clusters exist:
  - Neutral clusters: home to the unclaimed planets players colonize. The galaxy
    grows new neutral clusters on demand; each has a soft capacity (~32 planets)
    and a new cluster opens only once the existing ones are full.
  - Doronzo clusters (the fixed ids in DORONZO_CLUSTER_IDS): the domain of the
    Doronzo Empire, a hostile NPC whose planets are all at maximum level. They form a
    contiguous block at the heart of the galaxy, seeded at startup and wired like any
    other cluster.
"""

import logging
import random
import time

from sqlalchemy import func

from models import NodeConnection, Planet, Player, SpaceNode

from .biology import sync_names
from .constants import (
    BALL_COLORS,
    BALL_COLOR_WEIGHTS,
    CLUSTER_CAPACITY_RANGE,
    DORONZO_CLUSTER_IDS,
    DORONZO_CLUSTER_SIZE,
    GRAPH_CONNECTIONS_PER_NODE,
    INTER_CLUSTER_WEIGHT_RANGE,
    INTRA_CLUSTER_WEIGHT_RANGE,
    MAX_PLANET_LEVEL,
)
from .planets import calculate_level

logger = logging.getLogger(__name__)

DORONZO_EMPIRE_USERNAME = "Impero Doronzo"
DORONZO_PLANET_COUNT = len(DORONZO_CLUSTER_IDS) * DORONZO_CLUSTER_SIZE


def is_doronzo_cluster(cluster: int) -> bool:
    """True if the cluster id belongs to the Doronzo Empire."""
    return cluster in DORONZO_CLUSTER_IDS


def _add_edge(db, a_id: int, b_id: int, weight: int) -> None:
    """Add an undirected edge (node_a_id < node_b_id) with the given weight."""
    if a_id == b_id:
        return
    a, b = (a_id, b_id) if a_id < b_id else (b_id, a_id)
    db.add(NodeConnection(node_a_id=a, node_b_id=b, weight=max(1, weight)))


def _neutral_cluster_capacity(cluster: int) -> int:
    """A neutral cluster's soft capacity: deterministic per id, averaging ~32 planets."""
    return random.Random(cluster).randint(*CLUSTER_CAPACITY_RANGE)


def _neutral_node_counts(db) -> dict[int, int]:
    """Node count per existing neutral cluster (Doronzo clusters excluded)."""
    rows = (
        db.query(SpaceNode.cluster, func.count(SpaceNode.id))
        .filter(SpaceNode.cluster >= 0)
        .group_by(SpaceNode.cluster)
        .all()
    )
    return {c: n for c, n in rows if not is_doronzo_cluster(c)}


def _pick_neutral_cluster(db) -> int:
    """Pick a neutral cluster to grow into, filling existing clusters up to their soft
    capacity before opening a new one. Returns a fresh cluster id when all are full."""
    counts = _neutral_node_counts(db)
    with_room = [
        (n, c) for c, n in counts.items() if n < _neutral_cluster_capacity(c)
    ]
    if with_room:
        # Pack the fullest cluster that still has room, so clusters stay dense.
        return max(with_room)[1]
    # All clusters full (or none yet): open the smallest unused neutral id.
    used = set(counts) | set(DORONZO_CLUSTER_IDS)
    cid = 0
    while cid in used:
        cid += 1
    return cid


def _wire_new_node(db, node: SpaceNode) -> None:
    """Connect a freshly created node into its cluster (cheap edges); if it is the
    first node of its cluster, bridge it into the rest of the graph (costly edge)."""
    peers = [
        r[0] for r in db.query(SpaceNode.id)
        .filter(SpaceNode.cluster == node.cluster, SpaceNode.id != node.id)
        .all()
    ]
    if peers:
        for pid in random.sample(peers, min(GRAPH_CONNECTIONS_PER_NODE, len(peers))):
            _add_edge(db, node.id, pid, random.randint(*INTRA_CLUSTER_WEIGHT_RANGE))
        return
    # First node of this cluster: bridge to any existing node so it stays reachable.
    other = db.query(SpaceNode.id).filter(SpaceNode.id != node.id).first()
    if other is not None:
        _add_edge(db, node.id, other[0], random.randint(*INTER_CLUSTER_WEIGHT_RANGE))


def generate_planet(db, cluster: int = None) -> Planet:
    """Generate a new unclaimed planet in a neutral cluster and wire it into the graph."""
    now = int(time.time())
    if cluster is None:
        cluster = _pick_neutral_cluster(db)

    node = SpaceNode(type="planet", cluster=cluster, name="")
    db.add(node)
    db.flush()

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
    logger.info("Generated planet in cluster %d (node %d)", cluster, node.id)
    return planet


def ensure_planets_available(db=None, min_unassigned: int = 5) -> bool:
    """Generate planets until at least min_unassigned are unclaimed. Returns False if no planets exist."""
    if db is None:
        from database import get_db
        with get_db() as owned_db:
            return ensure_planets_available(owned_db, min_unassigned)
    count = db.query(Planet).filter(
        Planet.owner_id.is_(None),
        Planet.tutorial_owner_id.is_(None),
    ).count()
    while count < min_unassigned:
        generate_planet(db)
        count += 1
    return count > 0


def _public_unassigned_counts_by_neutral_cluster(db) -> dict[int, int]:
    """Public unclaimed planets per neutral cluster (clusters with none are omitted)."""
    rows = (
        db.query(SpaceNode.cluster, func.count(Planet.id))
        .join(Planet, Planet.node_id == SpaceNode.id)
        .filter(
            Planet.owner_id.is_(None),
            Planet.tutorial_owner_id.is_(None),
            SpaceNode.cluster >= 0,
        )
        .group_by(SpaceNode.cluster)
        .all()
    )
    return {c: n for c, n in rows if not is_doronzo_cluster(c)}


def ensure_starter_planet_pair_available(db=None) -> bool:
    """Ensure at least one neutral cluster has two public planets for registration."""
    if db is None:
        from database import get_db
        with get_db() as owned_db:
            return ensure_starter_planet_pair_available(owned_db)

    free_counts = _public_unassigned_counts_by_neutral_cluster(db)
    if any(count >= 2 for count in free_counts.values()):
        return True

    # Top up a single cluster to a full pair, preferring one that already holds a free
    # planet (least work); otherwise grow into a cluster that still has room.
    if free_counts:
        cluster = max(free_counts, key=lambda cid: (free_counts[cid], cid))
    else:
        cluster = _pick_neutral_cluster(db)
    for _ in range(2 - free_counts.get(cluster, 0)):
        generate_planet(db, cluster=cluster)
    return True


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


def _seed_doronzo_planets(db, npc: Player, now: int) -> int:
    """Fill each fixed Doronzo cluster up to DORONZO_CLUSTER_SIZE maxed planets, wiring
    them with cheap intra-cluster edges and (for each cluster's first node) a normal
    inter-cluster bridge into the rest of the graph. Idempotent: only missing planets are
    created. Returns the number of planets added."""
    added = 0
    for cid in DORONZO_CLUSTER_IDS:
        members = [
            r[0] for r in db.query(SpaceNode.id).filter(SpaceNode.cluster == cid).all()
        ]
        while len(members) < DORONZO_CLUSTER_SIZE:
            node = SpaceNode(type="planet", cluster=cid, name="")
            db.add(node)
            db.flush()
            db.add(_make_maxed_planet(node.id, npc.id, now))
            if members:
                for pid in random.sample(members, min(GRAPH_CONNECTIONS_PER_NODE, len(members))):
                    _add_edge(db, node.id, pid, random.randint(*INTRA_CLUSTER_WEIGHT_RANGE))
            else:
                # First node of this cluster: bridge into the rest of the graph so the
                # cluster stays reachable, like any other cluster.
                other = db.query(SpaceNode.id).filter(SpaceNode.id != node.id).first()
                if other is not None:
                    _add_edge(db, node.id, other[0], random.randint(*INTER_CLUSTER_WEIGHT_RANGE))
            members.append(node.id)
            added += 1
    return added


def ensure_doronzo_empire(db=None) -> Player:
    """Ensure the Doronzo Empire NPC exists and owns DORONZO_PLANET_COUNT maxed planets.
    Idempotent: only the missing planets are created."""
    if db is None:
        from database import get_db
        with get_db() as owned_db:
            return ensure_doronzo_empire(owned_db)

    npc = db.query(Player).filter(Player.username == DORONZO_EMPIRE_USERNAME).first()
    if npc is None:
        npc = Player(username=DORONZO_EMPIRE_USERNAME, is_owner=False, is_admin=False)
        db.add(npc)
        db.flush()

    if db.query(Planet).filter(Planet.owner_id == npc.id).count() >= DORONZO_PLANET_COUNT:
        return npc

    added = _seed_doronzo_planets(db, npc, int(time.time()))
    logger.info("Seeded Doronzo Empire with %d maxed planets", added)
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


def starter_planet_pair_candidates(db) -> "list[tuple[Planet, Planet]]":
    """Return one public unclaimed starter pair for each neutral cluster that has room.

    Registration consumes a double slot: one planet becomes the capital, the other
    is reserved as that player's private tutorial colony.
    """
    rows = (
        db.query(Planet, SpaceNode.cluster)
        .join(SpaceNode, Planet.node_id == SpaceNode.id)
        .filter(
            Planet.owner_id.is_(None),
            Planet.tutorial_owner_id.is_(None),
            SpaceNode.cluster >= 0,
            SpaceNode.cluster.notin_(DORONZO_CLUSTER_IDS),
        )
        .with_for_update()
        .all()
    )
    by_cluster: dict[int, list[Planet]] = {}
    for planet, cluster in rows:
        by_cluster.setdefault(cluster, []).append(planet)
    clusters = [planets for planets in by_cluster.values() if len(planets) >= 2]
    random.shuffle(clusters)
    return [tuple(random.sample(planets, 2)) for planets in clusters]


def pick_starter_planet_pair(db) -> "tuple[Planet, Planet] | None":
    """Return a starter pair from the first neutral cluster that has a double slot."""
    candidates = starter_planet_pair_candidates(db)
    return candidates[0] if candidates else None
