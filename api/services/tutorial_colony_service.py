"""Private tutorial colony provisioning."""
import math
import random
import time
from typing import Optional

from fastapi import HTTPException, status

from game.constants import (
    BALL_COLORS,
    BALL_COLOR_WEIGHTS,
    GALAXY_SIZE,
    TRAVEL_SECS_PER_UNIT,
)
from game.planets import calculate_level
from models import Event, ItemCatalog, NodeConnection, Planet, Player, Ship, SpaceNode
from repositories.items import get_or_create_base_item

TUTORIAL_COLONY_TRAVEL_SECONDS = 10 * 60


def _tutorial_colony_position(db, home_node: SpaceNode, distance: int) -> tuple[int, int, int]:
    occupied = {(n.x, n.y, n.z) for n in db.query(SpaceNode.x, SpaceNode.y, SpaceNode.z).all()}
    directions = (
        (1, 0, 0), (-1, 0, 0),
        (0, 1, 0), (0, -1, 0),
        (0, 0, 1), (0, 0, -1),
    )
    base_distance = max(1, int(distance))
    for offset in range(base_distance, base_distance + 100):
        for dx, dy, dz in directions:
            x = home_node.x + dx * offset
            y = home_node.y + dy * offset
            z = home_node.z + dz * offset
            if 0 <= x <= GALAXY_SIZE and 0 <= y <= GALAXY_SIZE and 0 <= z <= GALAXY_SIZE and (x, y, z) not in occupied:
                return x, y, z

    for offset in range(1, GALAXY_SIZE + 1):
        x = (home_node.x + offset) % (GALAXY_SIZE + 1)
        y = home_node.y
        z = home_node.z
        if (x, y, z) not in occupied:
            return x, y, z
    raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Galaxy full")


def _first_owned_planet(db, player_id: int) -> Optional[Planet]:
    owned = (
        db.query(Planet)
        .join(SpaceNode, Planet.node_id == SpaceNode.id)
        .filter(Planet.owner_id == player_id)
        .order_by(Planet.is_capital.desc(), Planet.id.asc())
        .all()
    )
    return owned[0] if len(owned) == 1 else None


def _active_tutorial_colony(db, player_id: int) -> Optional[Planet]:
    return (
        db.query(Planet)
        .filter(
            Planet.tutorial_owner_id == player_id,
            Planet.owner_id.is_(None),
        )
        .first()
    )


def _engine_module_for_tutorial(db, player_id: int, fallback=None):
    if fallback is not None:
        return fallback
    ship = db.query(Ship).filter(Ship.owner_id == player_id).order_by(Ship.id.asc()).first()
    if ship and ship.engine_id:
        module = db.get(ItemCatalog, ship.engine_id)
        if module is not None:
            return module
    return get_or_create_base_item(db, "Basic Engine", "engine")


def _first_move_recorded(db, player_id: int) -> bool:
    return db.query(Event.id).filter(
        Event.player_id == player_id,
        Event.event_type == "first_move",
    ).first() is not None


def _create_tutorial_colony_planet(db, player: Player, capital: Planet, engine_module, now: int) -> Planet:
    speed = max(1, int(engine_module.bonus or 1))
    travel_weight = max(1, math.ceil(TUTORIAL_COLONY_TRAVEL_SECONDS * speed / TRAVEL_SECS_PER_UNIT))
    x, y, z = _tutorial_colony_position(db, capital.node, travel_weight)

    node = SpaceNode(type="planet", x=x, y=y, z=z, name="")
    db.add(node)
    db.flush()

    atm = random.choice([0, 100])
    temp = random.choice([0, 100])
    planet = Planet(
        node_id=node.id,
        owner_id=None,
        tutorial_owner_id=player.id,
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

    a, b = sorted((capital.node_id, node.id))
    db.add(NodeConnection(node_a_id=a, node_b_id=b, weight=travel_weight))
    return planet


def ensure_tutorial_colony_planet(db, player: Player, *, capital: Planet = None, engine_module=None, now: int = None) -> Optional[Planet]:
    """Ensure a one-planet beginner has a private colony target ten minutes away."""
    locked_player = (
        db.query(Player)
        .filter(Player.id == player.id)
        .with_for_update()
        .one_or_none()
    )
    if locked_player is None:
        return None

    existing = _active_tutorial_colony(db, locked_player.id)
    if existing is not None:
        return existing
    if _first_move_recorded(db, locked_player.id):
        return None

    home = capital or _first_owned_planet(db, locked_player.id)
    if home is None:
        return None

    module = _engine_module_for_tutorial(db, locked_player.id, fallback=engine_module)
    return _create_tutorial_colony_planet(db, locked_player, home, module, now or int(time.time()))
