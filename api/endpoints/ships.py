"""Ship endpoints."""
from fastapi import APIRouter, Depends, HTTPException, Query, status
from typing import Optional

from api.database import get_db
from api.endpoints._deps import (
    delete_or_404, ensure_unique, get_current_player_dep,
    inventory_response, list_response, or_404, require_admin,
)
from api.schemas.limits import SHIP_NAME_MAX_LENGTH
from api.schemas.planet import PlanetResponse
from api.schemas.ship import (
    DetectedShipListResponse,
    DetectedShipResponse,
    MapShipListResponse,
    ShipResponse,
    ShipCreate,
    ShipUpdate,
    ShipListResponse,
)
from api.services.ship_service import (
    get_ship_by_id,
    get_ship_by_name,
    get_ships_by_owner,
    get_all_ships,
    get_visible_ship_markers,
    get_recon_ship,
    create_ship,
    update_ship,
    delete_ship,
    count_ships,
)
from sqlalchemy.orm import Session
from game.galaxy_generation import is_reserved_ship_name
from models import Item
from repositories.ships import orbit_planet, ships_in_orbit_with_tier

router = APIRouter(prefix="/ships", tags=["ships"])


def _is_admin_player(player) -> bool:
    return bool(player.is_admin or player.is_owner)


def _require_ship_view(ship, current_player):
    if ship.owner_id != current_player.id and not _is_admin_player(current_player):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not your ship")


@router.get("/", response_model=ShipListResponse)
def list_ships(
    skip: int = Query(0, ge=0),
    limit: int = Query(100, le=1000),
    owner_id: Optional[int] = Query(None),
    node_id: Optional[int] = Query(None),
    db: Session = Depends(get_db),
    current_player=Depends(get_current_player_dep),
):
    if owner_id is not None:
        if owner_id != current_player.id and not _is_admin_player(current_player):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not authorized")
        ships = get_ships_by_owner(db, owner_id)
        total = len(ships)
    elif not _is_admin_player(current_player):
        if node_id is not None:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Admin access required")
        ships = get_ships_by_owner(db, current_player.id)
        total = len(ships)
    else:
        ships = get_all_ships(db, skip=skip, limit=limit, node_id=node_id)
        total = count_ships(db)
    return list_response(ShipListResponse, "ships", ships, total)


@router.get("/by-name/{name}", response_model=ShipResponse)
def read_ship_by_name(name: str, db: Session = Depends(get_db), current_player=Depends(get_current_player_dep)):
    ship = or_404(get_ship_by_name(db, name), "Ship not found")
    _require_ship_view(ship, current_player)
    return ship


@router.get("/visible", response_model=MapShipListResponse)
def read_visible_ships(
    db: Session = Depends(get_db),
    current_player=Depends(get_current_player_dep),
):
    """Other players' ships the current player can detect across the whole map (sensors vs
    cloaking), for drawing as markers. Travelling ships are included; the player's own ships
    are not (the client draws those itself)."""
    markers = get_visible_ship_markers(db, current_player)
    return MapShipListResponse(ships=markers, count=len(markers))


@router.get("/{ship_id}/detected-ships", response_model=DetectedShipListResponse)
def read_detected_ships(
    ship_id: int,
    db: Session = Depends(get_db),
    current_player=Depends(get_current_player_dep),
):
    ship = or_404(get_ship_by_id(db, ship_id), "Ship not found")
    if ship.owner_id != current_player.id and not (current_player.is_admin or current_player.is_owner):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not your ship")
    detected = [
        DetectedShipResponse(ship=target, tier=tier)
        for target, tier in ships_in_orbit_with_tier(db, ship)
    ]
    return DetectedShipListResponse(ships=detected, count=len(detected))


@router.get("/{ship_id}/orbit-planet", response_model=Optional[PlanetResponse])
def read_ship_orbit_planet(
    ship_id: int,
    db: Session = Depends(get_db),
    current_player=Depends(get_current_player_dep),
):
    """The planet the ship is currently orbiting (arrived on a planet node), or null when it is travelling
    or sitting on an empty node. A targeted single-row lookup so the planet screen never has to fetch the
    whole galaxy just to resolve 'the planet I'm parked at' (which stalled on large galaxies)."""
    ship = or_404(get_ship_by_id(db, ship_id), "Ship not found")
    _require_ship_view(ship, current_player)
    return orbit_planet(db, ship)


@router.get("/{ship_id}", response_model=ShipResponse)
def read_ship(ship_id: int, db: Session = Depends(get_db), current_player=Depends(get_current_player_dep)):
    """Ship detail with access control — the single endpoint for both the player's own ship and the
    read-only inspection of another player's ship. Own ships (or admin) get the full sheet. A foreign ship
    is returned ONLY when it is intel-tier visible from one of the caller's ships, and then as a redacted
    RECON view: the current energy is hidden (hull/modules/status are still shown). Cargo contents stay
    behind the owner-only /ships/{id}/inventory endpoint, so they are never exposed here."""
    ship = or_404(get_ship_by_id(db, ship_id), "Ship not found")
    if ship.owner_id == current_player.id or _is_admin_player(current_player):
        return ship
    # Foreign: allow only when intel-visible from one of the caller's ships → redacted recon view.
    if any(get_recon_ship(db, my_ship, ship_id) is not None
           for my_ship in get_ships_by_owner(db, current_player.id)):
        recon = ShipResponse.model_validate(ship)
        recon.energy = None   # don't reveal the enemy's current charge
        return recon
    raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Ship not in sensor range")


@router.post("/", response_model=ShipResponse, status_code=201)
def create_new_ship(ship: ShipCreate, db: Session = Depends(get_db), _=Depends(require_admin)):
    if is_reserved_ship_name(ship.name):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"Name '{ship.name}' is reserved")
    ensure_unique(get_ship_by_name(db, ship.name), "Ship name already exists")
    return create_ship(db, ship.model_dump())


@router.put("/{ship_id}", response_model=ShipResponse)
def update_existing_ship(
    ship_id: int,
    ship_update: ShipUpdate,
    db: Session = Depends(get_db),
    current_player=Depends(get_current_player_dep),
):
    ship = or_404(get_ship_by_id(db, ship_id), "Ship not found")
    if ship.owner_id != current_player.id and not (current_player.is_admin or current_player.is_owner):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not your ship")
    update_data = ship_update.model_dump(exclude_unset=True)
    if not _is_admin_player(current_player):
        disallowed = set(update_data) - {"name"}
        if disallowed:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only ship name can be updated")
    if "name" in update_data:
        name = (update_data["name"] or "").strip()
        if not name:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Ship name is required")
        if len(name) > SHIP_NAME_MAX_LENGTH:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"Ship name must be {SHIP_NAME_MAX_LENGTH} characters or fewer")
        if is_reserved_ship_name(name):
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"Name '{name}' is reserved")
        update_data["name"] = name
        existing = get_ship_by_name(db, name)
        if existing and existing.id != ship_id:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Ship name already exists")
    updated_ship = or_404(update_ship(db, ship_id, update_data), "Ship not found")
    if "name" in update_data and updated_ship.owner_id:
        try:
            from api.services.after_commit import publish_after_commit
            from api.services.tick_service import _ship_payload
            from models import Ship as ShipModel
            payload = _ship_payload(db, updated_ship)
            notified = {updated_ship.owner_id}
            publish_after_commit(db, updated_ship.owner_id, "ship", payload)
            for watcher in db.query(ShipModel).filter(
                ShipModel.current_node_id == updated_ship.current_node_id,
                ShipModel.arrival_epoch_seconds == 0,
                ShipModel.id != updated_ship.id,
            ).all():
                if watcher.owner_id and watcher.owner_id not in notified:
                    publish_after_commit(db, watcher.owner_id, "ship", payload)
                    notified.add(watcher.owner_id)
        except Exception:
            pass
    return updated_ship


@router.delete("/{ship_id}", status_code=204)
def delete_existing_ship(ship_id: int, db: Session = Depends(get_db), _=Depends(require_admin)):
    delete_or_404(delete_ship(db, ship_id), "Ship not found")
    return None


@router.get("/{ship_id}/inventory")
def ship_inventory(
    ship_id: int,
    db: Session = Depends(get_db),
    current_player=Depends(get_current_player_dep),
):
    ship = or_404(get_ship_by_id(db, ship_id), "Ship not found")
    if ship.owner_id != current_player.id and not (current_player.is_admin or current_player.is_owner):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not your ship")
    return inventory_response(db, Item.ship_id, ship_id)
