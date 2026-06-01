"""ItemCatalog service layer."""
from typing import Optional, List
from sqlalchemy.orm import Session

from models import ItemCatalog
from api.services import crud
from repositories.items import item_by_name


def get_item_by_id(db: Session, item_id: int) -> Optional[ItemCatalog]:
    return crud.get_by_id(db, ItemCatalog, item_id)


def get_item_by_name(db: Session, name: str) -> Optional[ItemCatalog]:
    return item_by_name(db, name)


def get_items_by_owner(db: Session, owner_id: int) -> List[ItemCatalog]:
    return crud.list_by_field(db, ItemCatalog, ItemCatalog.owner_id, owner_id)


def get_all_items(db: Session, skip: int = 0, limit: int = 100) -> List[ItemCatalog]:
    return crud.get_all(db, ItemCatalog, skip=skip, limit=limit)


def create_item(db: Session, item_data: dict) -> ItemCatalog:
    return crud.create(db, ItemCatalog, item_data)


def update_item(db: Session, item_id: int, update_data: dict) -> Optional[ItemCatalog]:
    return crud.update(db, ItemCatalog, item_id, update_data)


def delete_item(db: Session, item_id: int) -> bool:
    return crud.delete(db, ItemCatalog, item_id)


def count_items(db: Session) -> int:
    return crud.count(db, ItemCatalog)


def get_items_by_type(db: Session, item_type: str) -> List[ItemCatalog]:
    return crud.list_by_field(db, ItemCatalog, ItemCatalog.type, item_type)
