"""Shared lookup, response, and auth helpers for API endpoints."""
from typing import Optional

from fastapi import Depends, Header, HTTPException, status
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


def get_ship_or_404(ship_id: int, db) -> Ship:
    return or_404(db.get(Ship, ship_id), "Ship not found")


def get_planet_or_404(planet_id: int, db) -> Planet:
    return or_404(db.get(Planet, planet_id), "Planet not found")


def get_current_player_dep(authorization: Optional[str] = Header(None), db: Session = Depends(get_db)):
    from api.services.auth_service import get_current_player
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Not authenticated")
    return get_current_player(db, authorization[7:])


def require_admin(current_player=Depends(get_current_player_dep)):
    if not (current_player.is_admin or current_player.is_owner):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Admin access required")
    return current_player
