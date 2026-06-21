"""Ship service layer."""
from typing import Optional, List
from sqlalchemy.orm import Session, selectinload

from models import Ship, SpaceNode
from api.schemas.ship import MapShipMarker
from api.services import crud
from api.services.tick_service import update_ship_travel
from repositories.ships import detectable_ship_tier, ship_for_user, visible_ships_for_player


def _refresh_ship(db: Session, ship: Optional[Ship]) -> Optional[Ship]:
    if ship is not None and update_ship_travel(db, ship):
        _sync_ship_nodes(db, ship)
    return ship


def _refresh_ships(db: Session, ships: List[Ship]) -> List[Ship]:
    for ship in ships:
        if update_ship_travel(db, ship):
            _sync_ship_nodes(db, ship)
    return ships


def _sync_ship_nodes(db: Session, ship: Ship) -> None:
    ship.current_node = db.get(SpaceNode, ship.current_node_id) if ship.current_node_id else None
    ship.destination_node = db.get(SpaceNode, ship.destination_node_id) if ship.destination_node_id else None


def _ship_options():
    return [
        selectinload(Ship.owner),
        selectinload(Ship.current_node),
        selectinload(Ship.destination_node),
    ]


def get_ship_by_id(db: Session, ship_id: int) -> Optional[Ship]:
    ship = db.query(Ship).options(*_ship_options()).filter(Ship.id == ship_id).first()
    return _refresh_ship(db, ship)


def get_ship_by_name(db: Session, name: str) -> Optional[Ship]:
    ship = db.query(Ship).options(*_ship_options()).filter(Ship.name == name).first()
    return _refresh_ship(db, ship)


def get_ships_by_owner(db: Session, owner_id: int) -> List[Ship]:
    ships = db.query(Ship).options(*_ship_options()).filter(Ship.owner_id == owner_id).all()
    return _refresh_ships(db, ships)


def get_all_ships(db: Session, skip: int = 0, limit: int = 100, node_id: Optional[int] = None) -> List[Ship]:
    q = db.query(Ship).options(*_ship_options())
    if node_id is not None:
        q = q.filter(Ship.current_node_id == node_id)
    ships = q.offset(skip).limit(limit).all()
    return _refresh_ships(db, ships)


def create_ship(db: Session, ship_data: dict) -> Ship:
    return crud.create(db, Ship, ship_data)


def update_ship(db: Session, ship_id: int, update_data: dict) -> Optional[Ship]:
    return crud.update(db, Ship, ship_id, update_data)


def delete_ship(db: Session, ship_id: int) -> bool:
    return crud.delete(db, Ship, ship_id)


def count_ships(db: Session) -> int:
    return crud.count(db, Ship)


def get_visible_ship_markers(db: Session, player) -> List[MapShipMarker]:
    """Map markers for every other ship the player's ship can detect (sensors vs cloaking),
    anywhere on the map. Returns an empty list when the player has no ship. Identity is
    withheld for the 'contact' tier so it renders as an anonymous blip."""
    observer = ship_for_user(db, player)
    if observer is None:
        return []
    markers = []
    for ship, tier in visible_ships_for_player(db, observer):
        identified = tier == "intel"
        markers.append(MapShipMarker(
            id=ship.id,
            tier=tier,
            owner_id=ship.owner_id if identified else None,
            name=ship.name if identified else None,
            faction_tag=(ship.owner.faction_tag if identified and ship.owner else None),
            current_node_id=ship.current_node_id,
            next_hop_node_id=ship.next_hop_node_id,
            departure_epoch_seconds=ship.departure_epoch_seconds,
            arrival_epoch_seconds=ship.arrival_epoch_seconds,
            paused_epoch_seconds=ship.paused_epoch_seconds,
        ))
    return markers


def get_recon_ship(db: Session, observer_ship: Ship, target_ship_id: int) -> Optional[Ship]:
    """Full detail for another player's ship, but only when the observer can identify it
    ('intel' tier) on its sensors. Returns None when the target is undetectable or only a
    'contact'-tier blip. The returned ship is eager-loaded/refreshed like get_ship_by_id so
    its modules and owner serialize for the read-only inspection view.

    Gated directly on detectability (sensors vs cloaking) rather than membership in
    visible_ships_for_player, so it does not inherit that function's map-only exclusion of
    parked NPC garrisons — those are intel-tier detectable and must stay inspectable."""
    target = db.query(Ship).filter(Ship.id == target_ship_id).first()
    if detectable_ship_tier(db, observer_ship, target) != "intel":
        return None
    return get_ship_by_id(db, target_ship_id)
