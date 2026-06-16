from typing import Optional

from sqlalchemy import or_

from game.economy import detection_tier, effective_cloaking, effective_sensors
from game.graph import nodes_within_hops
from models import Planet, Ship, Item, Player, SpaceNode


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


def visible_ships_for_player(db, observer_ship) -> list[tuple[Ship, str]]:
    """Every other player's ship the observer can detect, with its detection tier ('intel' or
    'contact'); 'hidden' ones are excluded.

    Detection is gated by SENSOR RANGE on the graph: a ship is only detectable when its node is
    within `effective_sensors` graph-hops of the observer's node (BFS; sensors 0 / unpowered → only
    the observer's own node). Within range the tier is the usual sensors-vs-cloaking duel. Range
    replaces the old whole-map scan, so the candidate set is the small reachable neighbourhood
    instead of every ship on the map.

    Includes ships that are travelling (gated by their current node), so the map can show enemy
    movement. The observer's own ships are skipped (the client draws those itself). Parked NPC
    garrisons are excluded too — a moving NPC raider still shows. This is a pure read: it relies on
    the tick to keep travelling ships' hop state current rather than refreshing it on every poll.
    """
    if observer_ship.current_node_id is None:
        return []
    sensors = effective_sensors(db, observer_ship)
    reach = nodes_within_hops(db, observer_ship.current_node_id, sensors)
    rows = []
    # Only ships sitting at a reachable node are candidates — a small, range-bounded set. A moving
    # ship is gated by its current node; parked NPC garrisons (owner_id < 0, not travelling) stay hidden.
    for s in db.query(Ship).filter(
        Ship.current_node_id.in_(reach),
        or_(Ship.owner_id >= 0, Ship.arrival_epoch_seconds != 0),
    ).all():
        if s.owner_id == observer_ship.owner_id:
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
