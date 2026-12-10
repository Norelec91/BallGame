from typing import Optional

from game.economy import detection_tier, effective_cloaking, effective_sensors
from game.graph import nodes_within_hops
from models import Planet, Ship, Item, Player, SpaceNode


def ship_for_user(db, player: Player) -> Optional[Ship]:
    return db.query(Ship).filter(Ship.owner_id == player.id).first()


def current_node(db, ship) -> Optional[SpaceNode]:
    """Return the SpaceNode the ship is currently at, or None if traveling or unplaced."""
    if ship.arrival_epoch_seconds != 0 or ship.current_node_id is None:
        return None
    return db.get(SpaceNode, ship.current_node_id)


def orbit_planet(db, ship) -> Optional[Planet]:
    if ship.arrival_epoch_seconds != 0 or ship.current_node_id is None:
        return None
    return db.query(Planet).filter(Planet.node_id == ship.current_node_id).first()


def _docked_together(a, b) -> bool:
    """Both ships at rest on the same node: there every ship is identified, whatever its cloak."""
    return (a.current_node_id is not None and a.current_node_id == b.current_node_id
            and (a.arrival_epoch_seconds or 0) == 0 and (b.arrival_epoch_seconds or 0) == 0)


def ships_in_orbit_with_tier(db, ship) -> list[tuple[Ship, str]]:
    """Co-orbiting ships, all 'intel': ships docked on the same node always identify each other
    (cloaking only hides a ship from a distance)."""
    if ship.arrival_epoch_seconds != 0:
        return []
    return [(s, "intel") for s in db.query(Ship).filter(Ship.current_node_id == ship.current_node_id).all()
            if s.id != ship.id and _docked_together(ship, s)]


def visible_ships_for_player(db, observer_ship) -> list[tuple[Ship, str]]:
    """Every other player's ship the observer can detect, with its detection tier ('intel' or
    'contact'); 'hidden' ones are excluded.

    Detection is gated by SENSOR RANGE on the graph: a ship is only detectable when its node is
    within `effective_sensors` graph-hops of the observer's node (BFS; sensors 0 / unpowered → only
    the observer's own node). Within range the tier is the usual sensors-vs-cloaking duel. Range
    replaces the old whole-map scan, so the candidate set is the small reachable neighbourhood
    instead of every ship on the map. Ships docked on the observer's own node (with the observer
    docked too) are always 'intel'.

    Includes ships that are travelling (gated by their current node), so the map can show enemy
    movement. The observer's own ships are skipped (the client draws those itself). NPC ships —
    including parked garrisons — are detected like any other: the sensor range and the
    sensors-vs-cloaking duel are the only gates. This is a pure read: it relies on the tick to keep
    travelling ships' hop state current rather than refreshing it on every poll.
    """
    if observer_ship.current_node_id is None:
        return []
    sensors = effective_sensors(db, observer_ship)
    reach = nodes_within_hops(db, observer_ship.current_node_id, sensors)
    rows = []
    # Only ships sitting at a reachable node are candidates — a small, range-bounded set. A moving
    # ship is gated by its current node. NPC garrisons are not specially hidden; the sensor range
    # already bounds what is visible.
    for s in db.query(Ship).filter(
        Ship.current_node_id.in_(reach),
    ).all():
        if s.owner_id == observer_ship.owner_id:
            continue
        if _docked_together(observer_ship, s):
            rows.append((s, "intel"))
            continue
        tier = detection_tier(sensors, effective_cloaking(db, s))
        if tier == "hidden":
            continue
        rows.append((s, tier))
    return rows


def detectable_ship_tier(db, observer_ship, target_ship) -> Optional[str]:
    """Detection tier ('intel' or 'contact') of one specific target ship for the observer, or
    None when the observer cannot detect it. The only gates are the genuine intel rules: the
    target is not the observer's own ship, and sensors match or beat cloaking (or both ships are
    docked on the same node, where everyone is identified). NPC garrisons are detected
    like any other ship (no special hiding), matching visible_ships_for_player; this lookup also
    skips the sensor-range gate, so a targeted check (e.g. recon) works regardless of distance.
    """
    if target_ship is None or target_ship.id == observer_ship.id:
        return None
    if target_ship.owner_id == observer_ship.owner_id or _docked_together(observer_ship, target_ship):
        return "intel"
    tier = detection_tier(effective_sensors(db, observer_ship), effective_cloaking(db, target_ship))
    return None if tier == "hidden" else tier


def used_hold(db, ship) -> int:
    return sum(r.quantity for r in db.query(Item).filter(Item.ship_id == ship.id).all())


def _defending_owner_ids(db, owner_id: int) -> list[int]:
    """The planet owner plus their faction allies (everyone sharing the owner's faction). NPCs and
    unaffiliated players have no faction, so this is just [owner_id]."""
    owner = db.get(Player, owner_id)
    if owner is None or not owner.faction_id:
        return [owner_id]
    ally_ids = [pid for (pid,) in db.query(Player.id).filter(Player.faction_id == owner.faction_id).all()]
    return ally_ids or [owner_id]


def defender_ship_in_orbit(db, node_id: int, owner_id: int) -> Optional[Ship]:
    """A parked, battle-ready ship guarding the planet: the owner's own ship OR a faction ally's (any
    ship whose owner shares the planet owner's faction). Such a defender blocks conquest and other
    hostile actions at the node until it is destroyed."""
    if owner_id is None:
        return None
    return db.query(Ship).filter(
        Ship.owner_id.in_(_defending_owner_ids(db, owner_id)),
        Ship.current_node_id == node_id,
        Ship.arrival_epoch_seconds == 0,
        Ship.hp > 1,
    ).first()
