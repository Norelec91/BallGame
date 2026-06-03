"""On-demand procedural galaxy generation.

New nodes are placed by sampling random coordinates and validating them
against the galactic density function. Each new node is connected to the
k nearest existing nodes in the graph.

Galactic density models a barred spiral galaxy similar to the Milky Way:
  - Thin disk: density decaying exponentially with radius (R) and height (z)
  - Logarithmic spiral arms: two arms winding around the center
  - Central bulge: dense sphere at the galaxy core
"""

import logging
import math
import random
import time

from models import Planet, SpaceNode

from .constants import BALL_COLORS, BALL_COLOR_WEIGHTS, GALAXY_SIZE
from .graph import connect_node
from .planets import calculate_level

logger = logging.getLogger(__name__)

_MAX_SAMPLE_ATTEMPTS = 100_000

_CENTER_X = GALAXY_SIZE // 2
_CENTER_Y = GALAXY_SIZE // 2
_CENTER_Z = GALAXY_SIZE // 2

_RADIAL_SCALE = GALAXY_SIZE * 0.22
_HEIGHT_SCALE  = GALAXY_SIZE * 0.07
_BULGE_SCALE   = GALAXY_SIZE * 0.08

_ARM_COUNT = 2
_ARM_PITCH = 0.25
_ARM_WIDTH = 0.45

_MAX_DENSITY = 0.04


def _density(x: int, y: int, z: int) -> float:
    dx = x - _CENTER_X
    dy = y - _CENTER_Y
    dz = z - _CENTER_Z

    R   = math.sqrt(dx * dx + dy * dy)
    r3d = math.sqrt(dx * dx + dy * dy + dz * dz)

    disk = math.exp(-R / _RADIAL_SCALE) * math.exp(-abs(dz) / _HEIGHT_SCALE)

    if R > 1.0:
        theta = math.atan2(dy, dx)
        phase = (_ARM_COUNT * theta - math.log(R) / math.tan(_ARM_PITCH)) % (2 * math.pi)
        if phase > math.pi:
            phase -= 2 * math.pi
        arm_mod = math.exp(-phase * phase / (2 * _ARM_WIDTH ** 2))
    else:
        arm_mod = 1.0

    bulge = math.exp(-r3d / _BULGE_SCALE)

    return (disk * (0.15 + 0.85 * arm_mod) + 0.4 * bulge) * _MAX_DENSITY


def _is_valid_slot(x: int, y: int, z: int) -> bool:
    p = _density(x, y, z)
    h = (x * 374_761_393 + y * 1_073_676_287 + z * 668_265_263) & 0xFFFFFFFF
    h ^= h >> 13
    h  = (h * 0xC2B2AE35) & 0xFFFFFFFF
    h ^= h >> 16
    return (h % 10_000) < int(p * 10_000)


def _sample_valid_position(occupied: set) -> tuple[int, int, int]:
    for _ in range(_MAX_SAMPLE_ATTEMPTS):
        x = random.randint(0, GALAXY_SIZE)
        y = random.randint(0, GALAXY_SIZE)
        z = random.randint(0, GALAXY_SIZE)
        if _is_valid_slot(x, y, z) and (x, y, z) not in occupied:
            return x, y, z
    raise RuntimeError("Galaxy is full: could not find a valid empty position")


def _load_occupied(db) -> set:
    return {(n.x, n.y, n.z) for n in db.query(SpaceNode.x, SpaceNode.y, SpaceNode.z).all()}


def generate_planet(db, occupied: set | None = None) -> Planet:
    """Generate a new planet node at a random valid position and wire it into the graph."""
    if occupied is None:
        occupied = _load_occupied(db)
    x, y, z = _sample_valid_position(occupied)
    occupied.add((x, y, z))
    now = int(time.time())

    node = SpaceNode(type="planet", x=x, y=y, z=z, name="")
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
    connect_node(db, node)
    logger.info("Generated planet %s at (%d, %d, %d)", node.name, x, y, z)
    return planet


def ensure_planets_available(db=None, min_unassigned: int = 5) -> bool:
    """Generate planets until at least min_unassigned are unclaimed. Returns False if galaxy is full."""
    if db is None:
        from database import get_db
        with get_db() as owned_db:
            return ensure_planets_available(owned_db, min_unassigned)
    count = db.query(Planet).filter(
        Planet.owner_id.is_(None),
        Planet.tutorial_owner_id.is_(None),
    ).count()
    if count >= min_unassigned:
        return True
    occupied = _load_occupied(db)
    while count < min_unassigned:
        try:
            generate_planet(db, occupied)
            count += 1
        except RuntimeError:
            break  # galaxy full — stop trying, return True if at least one planet exists
    return count > 0


def generate_asteroid(db, occupied: set | None = None) -> SpaceNode:
    """Generate an asteroid node at a random valid position and wire it into the graph."""
    if occupied is None:
        occupied = _load_occupied(db)
    x, y, z = _sample_valid_position(occupied)
    occupied.add((x, y, z))

    names = ["Vesta", "Ceres", "Pallas", "Juno", "Hygiea", "Interamnia", "Davida",
             "Europa", "Sylvia", "Eunomia", "Psyche", "Cybele", "Herculina",
             "Bamberga", "Thisbe", "Doris", "Camilla", "Eugenia", "Iris"]
    existing_names = {n.name for n in db.query(SpaceNode.name).filter(SpaceNode.type == "asteroid").all()}
    available = [n for n in names if n not in existing_names]
    name = random.choice(available) if available else f"AST-{random.randint(1000, 9999)}"

    node = SpaceNode(type="asteroid", x=x, y=y, z=z, name=name)
    db.add(node)
    db.flush()
    connect_node(db, node)
    logger.info("Generated asteroid %s at (%d, %d, %d)", name, x, y, z)
    return node


def ensure_asteroids_available(db=None, target: int = 5) -> None:
    """Generate asteroids until at least target exist in the galaxy."""
    if db is None:
        from database import get_db
        with get_db() as owned_db:
            return ensure_asteroids_available(owned_db, target)
    count = db.query(SpaceNode).filter(SpaceNode.type == "asteroid").count()
    if count >= target:
        return
    occupied = _load_occupied(db)
    while count < target:
        try:
            generate_asteroid(db, occupied)
            count += 1
        except RuntimeError:
            break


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
