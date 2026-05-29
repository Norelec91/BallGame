"""Item endpoints."""
from fastapi import APIRouter, Depends, Query
from typing import Optional

from api.database import get_db
from api.endpoints._deps import delete_or_404, ensure_unique, list_response, or_404, require_admin
from api.schemas.item import ItemResponse, ItemCreate, ItemUpdate, ItemListResponse
from api.services.item_service import (
    get_item_by_id,
    get_item_by_name,
    get_items_by_owner,
    get_all_items,
    create_item,
    update_item,
    delete_item,
    count_items,
    get_items_by_type,
)
from sqlalchemy.orm import Session

router = APIRouter(prefix="/items", tags=["items"])


@router.get("/", response_model=ItemListResponse)
def list_items(
    skip: int = Query(0, ge=0),
    limit: int = Query(100, le=1000),
    owner_id: Optional[int] = Query(None),
    item_type: Optional[str] = Query(None),
    db: Session = Depends(get_db),
):
    if owner_id is not None:
        items = get_items_by_owner(db, owner_id)
        total = len(items)
    elif item_type is not None:
        items = get_items_by_type(db, item_type)
        total = len(items)
    else:
        items = get_all_items(db, skip=skip, limit=limit)
        total = count_items(db)
    return list_response(ItemListResponse, "items", items, total)


@router.get("/by-name/{name}", response_model=ItemResponse)
def read_item_by_name(name: str, db: Session = Depends(get_db)):
    return or_404(get_item_by_name(db, name), "Item not found")


@router.get("/{item_id}", response_model=ItemResponse)
def read_item(item_id: int, db: Session = Depends(get_db)):
    return or_404(get_item_by_id(db, item_id), "Item not found")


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
