"""Small helpers for row-level locks around mutating game actions."""

from typing import Any

from models import Planet, Ship


def _obj_id(obj_or_id: Any) -> int:
    return int(getattr(obj_or_id, "id", obj_or_id))


def lock_ship(db, ship_or_id) -> Ship | None:
    """Lock and return a ship row for the current transaction."""
    ship_id = _obj_id(ship_or_id)
    return (
        db.query(Ship)
        .populate_existing()
        .filter(Ship.id == ship_id)
        .with_for_update()
        .one_or_none()
    )


def lock_planet(db, planet_or_id) -> Planet | None:
    """Lock and return a planet row for the current transaction."""
    planet_id = _obj_id(planet_or_id)
    return (
        db.query(Planet)
        .populate_existing()
        .filter(Planet.id == planet_id)
        .with_for_update()
        .one_or_none()
    )


def lock_ships(db, *ships_or_ids) -> dict[int, Ship]:
    """Lock multiple ship rows in id order to avoid ship-vs-ship deadlocks."""
    ids = sorted({_obj_id(ship_or_id) for ship_or_id in ships_or_ids})
    if not ids:
        return {}
    rows = (
        db.query(Ship)
        .populate_existing()
        .filter(Ship.id.in_(ids))
        .order_by(Ship.id)
        .with_for_update()
        .all()
    )
    return {int(ship.id): ship for ship in rows}


def lock_ship_and_planet(db, ship_or_id, planet_or_id) -> tuple[Ship | None, Planet | None]:
    """Lock the actor ship first, then the target planet."""
    return lock_ship(db, ship_or_id), lock_planet(db, planet_or_id)
