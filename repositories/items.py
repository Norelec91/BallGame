from typing import Optional

from sqlalchemy.orm.exc import MultipleResultsFound

from models import Item

SINGLETON_ITEMS = {
    "balls_red":    "Red Ball 🔴",
    "balls_yellow": "Yellow Ball 🟡",
    "balls_orange": "Orange Ball 🟠",
    "balls_blue":   "Blue Ball 🔵",
    "balls_green":  "Green Ball 🟢",
    "balls_purple": "Purple Ball 🟣",
}


def _create_item(db, **values) -> Item:
    item = Item(**values)
    db.add(item)
    db.flush()
    return item


def item_by_name(db, name: str) -> Optional[Item]:
    try:
        return db.query(Item).filter(Item.name == name).one_or_none()
    except MultipleResultsFound as exc:
        raise RuntimeError(f'Duplicate item name in database: "{name}"') from exc


def item_name(db, item_id: Optional[int]) -> str:
    if item_id is None:
        return "-"
    item = db.get(Item, item_id)
    return item.name if item else "-"


def find_or_create_singleton_item(db, type_: str, name: str) -> Item:
    expected_name = SINGLETON_ITEMS.get(type_)
    if expected_name is None or name != expected_name:
        raise ValueError(f'Invalid singleton item: type="{type_}", name="{name}"')
    item = db.query(Item).filter(Item.type == type_, Item.name == name).one_or_none()
    if item is None:
        item = _create_item(
            db,
            name=name,
            type=type_,
            ship_slot=None,
            bonus=0,
            cost=0,
            owner_id=None,
        )
    return item


def find_or_create_balls_item(db, color: str = "red") -> Item:
    type_ = f"balls_{color}"
    return find_or_create_singleton_item(db, type_, SINGLETON_ITEMS[type_])


def get_or_create_base_item(db, name: str, slot: str) -> Item:
    item = item_by_name(db, name)
    if item is None:
        item = _create_item(
            db,
            name=name,
            type="module",
            ship_slot=slot,
            bonus=1,
            cost=0,
            owner_id=None,
        )
    return item
