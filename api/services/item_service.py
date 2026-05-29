"""Item service layer."""
from typing import Optional, List
from sqlalchemy.orm import Session

from models import Item
from api.services import crud
from repositories.items import item_by_name


def get_item_by_id(db: Session, item_id: int) -> Optional[Item]:
    return crud.get_by_id(db, Item, item_id)


def get_item_by_name(db: Session, name: str) -> Optional[Item]:
    return item_by_name(db, name)


def get_items_by_owner(db: Session, owner_id: int) -> List[Item]:
    return crud.list_by_field(db, Item, Item.owner_id, owner_id)


def get_all_items(db: Session, skip: int = 0, limit: int = 100) -> List[Item]:
    return crud.get_all(db, Item, skip=skip, limit=limit)


def create_item(db: Session, item_data: dict) -> Item:
    return crud.create(db, Item, item_data)


def update_item(db: Session, item_id: int, update_data: dict) -> Optional[Item]:
    return crud.update(db, Item, item_id, update_data)


def delete_item(db: Session, item_id: int) -> bool:
    return crud.delete(db, Item, item_id)


def count_items(db: Session) -> int:
    return crud.count(db, Item)


def get_items_by_type(db: Session, item_type: str) -> List[Item]:
    return crud.list_by_field(db, Item, Item.type, item_type)
