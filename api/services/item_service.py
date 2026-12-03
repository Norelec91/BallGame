"""ItemCatalog service layer."""
from typing import Optional
from sqlalchemy.orm import Session

from models import ItemCatalog
from api.services import crud
from repositories.items import item_by_name


def get_item_by_id(db: Session, item_id: int) -> Optional[ItemCatalog]:
    return crud.get_by_id(db, ItemCatalog, item_id)


def get_item_by_name(db: Session, name: str) -> Optional[ItemCatalog]:
    return item_by_name(db, name)


def create_item(db: Session, item_data: dict) -> ItemCatalog:
    return crud.create(db, ItemCatalog, item_data)


def update_item(db: Session, item_id: int, update_data: dict) -> Optional[ItemCatalog]:
    return crud.update(db, ItemCatalog, item_id, update_data)


def delete_item(db: Session, item_id: int) -> bool:
    return crud.delete(db, ItemCatalog, item_id)


