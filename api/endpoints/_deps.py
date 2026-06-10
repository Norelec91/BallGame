"""Shared lookup, response, and auth helpers for API endpoints."""
from typing import Optional

from fastapi import Depends, Header, HTTPException, Response, status
from sqlalchemy.orm import Session

from api.database import get_db
from api.schemas.inventory import InventoryItemResponse
from models import Item, ItemCatalog, Planet, Ship


def or_404(item, detail: str):
    if item is None:
        raise HTTPException(status_code=404, detail=detail)
    return item


def ensure_unique(existing, detail: str) -> None:
    if existing:
        raise HTTPException(status_code=400, detail=detail)


def delete_or_404(deleted: bool, detail: str) -> None:
    if not deleted:
        raise HTTPException(status_code=404, detail=detail)


def list_response(response_model, field_name: str, items, count: int):
    return response_model(**{field_name: items, "count": count})


def inventory_response(db, location_column, owner_id: int):
    rows = db.query(Item).filter(location_column == owner_id).all()
    items = []
    for row in rows:
        cat = db.get(ItemCatalog, row.catalog_id)
        if cat:
            items.append(InventoryItemResponse(
                item_id=cat.id,
                id=row.id,
                name=cat.name,
                type=cat.type,
                quantity=row.quantity,
                usable=bool(cat.usable),
                ship_slot=cat.ship_slot,
                stored_energy=row.stored_energy or 0,
            ))
    return {"items": items, "count": len(items)}


def get_ship_or_404(ship_id: int, db, *, for_update: bool = False) -> Ship:
    if for_update:
        ship = db.query(Ship).populate_existing().filter(Ship.id == ship_id).with_for_update().one_or_none()
    else:
        ship = db.get(Ship, ship_id)
    return or_404(ship, "Ship not found")


def get_planet_or_404(planet_id: int, db, *, for_update: bool = False) -> Planet:
    if for_update:
        planet = db.query(Planet).populate_existing().filter(Planet.id == planet_id).with_for_update().one_or_none()
    else:
        planet = db.get(Planet, planet_id)
    return or_404(planet, "Planet not found")


def get_current_player_dep(
    response: Response,
    authorization: Optional[str] = Header(None),
    db: Session = Depends(get_db),
):
    from api.services.auth_service import get_current_player, refresh_token_if_stale
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Not authenticated")
    token = authorization[7:]
    player = get_current_player(db, token)
    # Sliding renewal: hand back a fresh token before the current one lapses so an active
    # session never expires mid-play. The webapp adopts it from this header.
    renewed = refresh_token_if_stale(token)
    if renewed:
        response.headers["X-Auth-Token"] = renewed
    return player


def require_admin(current_player=Depends(get_current_player_dep)):
    if not (current_player.is_admin or current_player.is_owner):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Admin access required")
    return current_player
