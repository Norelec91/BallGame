from typing import Optional

from sqlalchemy import or_

from game.economy import detection_tier, effective_cloaking, effective_sensors
from models import Planet, Ship, Item, Player, SpaceNode
from repositories.players import onboarding_owner_ids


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
    hidden_owner_ids = onboarding_owner_ids(db)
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
            if s.owner_id in hidden_owner_ids:
                continue
            tier = detection_tier(sensors, effective_cloaking(db, s))
            if tier == "hidden":
                continue
        rows.append((s, tier))
    return rows


def visible_ships_for_player(db, observer_ship) -> list[tuple[Ship, str]]:
    """Every other player's ship the observer can detect anywhere on the map, with its
    detection tier ('intel' or 'contact'); 'hidden' ones are excluded.

    Unlike ships_in_orbit_with_tier this ignores co-orbit/range entirely (the only gate is
    sensors vs cloaking) and includes ships that are travelling, so the map can show enemy
    movement. The observer's own ships are skipped (the client draws those itself). Parked NPC
    garrisons are excluded too — they are the bulk of the markers and make the map laggy; a
    moving NPC raider still shows. This is a pure read: it relies on the tick to keep travelling
    ships' hop state current rather than refreshing it on every poll.
    """
    sensors = effective_sensors(db, observer_ship)
    hidden_owner_ids = onboarding_owner_ids(db)
    rows = []
    # Hide parked NPC garrisons from the map (owner_id < 0, arrival_epoch_seconds == 0); a moving
    # NPC raider (arrival_epoch_seconds != 0) and every human-player ship still show.
    for s in db.query(Ship).filter(
        or_(Ship.owner_id >= 0, Ship.arrival_epoch_seconds != 0)
    ).all():
        if s.owner_id == observer_ship.owner_id:
            continue
        if s.owner_id in hidden_owner_ids:
            continue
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
    return sum(r.quantity for r in db.query(Item).filter(Item.ship_id == ship.id).all())


def defender_ship_in_orbit(db, node_id: int, owner_id: int) -> Optional[Ship]:
    return db.query(Ship).filter(
        Ship.owner_id == owner_id,
        Ship.current_node_id == node_id,
        Ship.arrival_epoch_seconds == 0,
        Ship.hp > 1,
    ).first()
