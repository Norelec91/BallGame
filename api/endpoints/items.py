"""Item endpoints."""
from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import or_
from typing import Optional

from api.database import get_db
from api.endpoints._deps import delete_or_404, ensure_unique, get_current_player_dep, list_response, or_404, require_admin
from api.schemas.item import ItemResponse, ItemCreate, ItemUpdate, ItemListResponse
from api.services.item_service import (
    get_item_by_id,
    get_item_by_name,
    create_item,
    update_item,
    delete_item,
)
from sqlalchemy.orm import Session
from models import ItemCatalog

router = APIRouter(prefix="/items", tags=["items"])


def _is_admin_player(player) -> bool:
    return bool(player.is_admin or player.is_owner)


def _viewable_item_or_404(item, current_player):
    item = or_404(item, "Item not found")
    if item.owner_id is None or item.owner_id == current_player.id or _is_admin_player(current_player):
        return item
    raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Item not found")


@router.get("/", response_model=ItemListResponse)
def list_items(
    skip: int = Query(0, ge=0),
    limit: int = Query(100, le=1000),
    owner_id: Optional[int] = Query(None),
    item_type: Optional[str] = Query(None),
    db: Session = Depends(get_db),
    current_player=Depends(get_current_player_dep),
):
    q = db.query(ItemCatalog)
    if owner_id is not None:
        if owner_id != current_player.id and not _is_admin_player(current_player):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not authorized")
        q = q.filter(ItemCatalog.owner_id == owner_id)
    elif not _is_admin_player(current_player):
        q = q.filter(or_(ItemCatalog.owner_id.is_(None), ItemCatalog.owner_id == current_player.id))
    if item_type is not None:
        q = q.filter(ItemCatalog.type == item_type)
    total = q.count()
    items = q.offset(skip).limit(limit).all()
    return list_response(ItemListResponse, "items", items, total)


@router.get("/by-name/{name}", response_model=ItemResponse)
def read_item_by_name(name: str, db: Session = Depends(get_db), current_player=Depends(get_current_player_dep)):
    return _viewable_item_or_404(get_item_by_name(db, name), current_player)


@router.get("/{item_id}", response_model=ItemResponse)
def read_item(item_id: int, db: Session = Depends(get_db), current_player=Depends(get_current_player_dep)):
    return _viewable_item_or_404(get_item_by_id(db, item_id), current_player)


@router.post("/", response_model=ItemResponse, status_code=201)
def create_new_item(item: ItemCreate, db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_unique(get_item_by_name(db, item.name), "Item name already exists")
    return create_item(db, item.model_dump())


@router.put("/{item_id}", response_model=ItemResponse)
def update_existing_item(item_id: int, item_update: ItemUpdate, db: Session = Depends(get_db), _=Depends(require_admin)):
    return or_404(update_item(db, item_id, item_update.model_dump(exclude_unset=True)), "Item not found")


@router.delete("/{item_id}", status_code=204)
def delete_existing_item(item_id: int, db: Session = Depends(get_db), _=Depends(require_admin)):
    delete_or_404(delete_item(db, item_id), "Item not found")
    return None
