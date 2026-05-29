from typing import Optional

from game.economy import detection_tier, effective_cloaking, effective_sensors
from models import Planet, Ship, ShipItem, Player, SpaceNode


def ship_for_user(db, player: Player) -> Optional[Ship]:
    return db.query(Ship).filter(Ship.owner_id == player.id).first()


def ship_by_name(db, name: str) -> Optional[Ship]:
    return db.query(Ship).filter(Ship.name == name).first()


def current_node(db, ship) -> Optional[SpaceNode]:
    """Return the SpaceNode the ship is currently at, or None if traveling or unplaced."""
    if ship.arrival_epoch_seconds != 0 or ship.current_node_id is None:
        return None
    return db.get(SpaceNode, ship.current_node_id)


def orbit_planet(db, ship) -> Optional[Planet]:
    if ship.arrival_epoch_seconds != 0 or ship.current_node_id is None:
        return None
    return db.query(Planet).filter(Planet.node_id == ship.current_node_id).first()


def ships_in_orbit_with_tier(db, ship) -> list[tuple[Ship, str]]:
    """Co-orbiting ships with detection tier ('intel' or 'contact'); 'hidden' ones are excluded."""
    if ship.arrival_epoch_seconds != 0:
        return []
    sensors = effective_sensors(db, ship)
    rows = []
    for s in db.query(Ship).all():
        if s.id == ship.id:
            continue
        if s.current_node_id != ship.current_node_id:
            continue
        if s.arrival_epoch_seconds != 0:
            continue
        if s.owner_id == ship.owner_id:
            tier = "intel"
        else:
            tier = detection_tier(sensors, effective_cloaking(db, s))
            if tier == "hidden":
                continue
        rows.append((s, tier))
    return rows


def player_ids_at_node(db, node_id: int) -> list[int]:
    """Return distinct owner IDs for ships docked at the given node."""
    rows = (
        db.query(Ship.owner_id)
        .filter(
            Ship.current_node_id == node_id,
            Ship.arrival_epoch_seconds == 0,
            Ship.owner_id.isnot(None),
        )
        .distinct()
        .all()
    )
    return [r[0] for r in rows]


def used_hold(db, ship) -> int:
    return sum(si.quantity for si in db.query(ShipItem).filter(ShipItem.ship_id == ship.id).all())


def defender_ship_in_orbit(db, node_id: int, owner_id: int) -> Optional[Ship]:
    return db.query(Ship).filter(
        Ship.owner_id == owner_id,
        Ship.current_node_id == node_id,
        Ship.arrival_epoch_seconds == 0,
        Ship.hp > 1,
    ).first()
