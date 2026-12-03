from typing import Optional

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm.exc import MultipleResultsFound

from models import ItemCatalog

SINGLETON_ITEMS = {
    "balls_red":    "Red Ball 🔴",
    "balls_yellow": "Yellow Ball 🟡",
    "balls_orange": "Orange Ball 🟠",
    "balls_blue":   "Blue Ball 🔵",
    "balls_green":  "Green Ball 🟢",
    "balls_purple": "Purple Ball 🟣",
    "balls_gray":   "Gray Ball 🔘",
    "balls_brown":  "Brown Ball 🟤",
    "balls_white":  "White Ball ⚪",
    "balls_black":  "Black Ball ⚫",
}


def _create_item_result(db, **values) -> tuple[ItemCatalog, bool]:
    item = ItemCatalog(**values)
    try:
        with db.begin_nested():
            db.add(item)
            db.flush()
        return item, True
    except IntegrityError:
        existing = item_by_name(db, values.get("name", ""))
        if existing is not None:
            return existing, False
        raise


def _create_item(db, **values) -> ItemCatalog:
    item, _ = _create_item_result(db, **values)
    return item


def create_item_catalog(db, **values) -> ItemCatalog:
    """Create an ItemCatalog row, or return the concurrent winner by name."""
    return _create_item(db, **values)


def create_item_catalog_result(db, **values) -> tuple[ItemCatalog, bool]:
    """Create an ItemCatalog row and report whether this transaction inserted it."""
    return _create_item_result(db, **values)


def item_by_name(db, name: str) -> Optional[ItemCatalog]:
    try:
        return db.query(ItemCatalog).filter(ItemCatalog.name == name).one_or_none()
    except MultipleResultsFound as exc:
        raise RuntimeError(f'Duplicate item name in database: "{name}"') from exc


def item_name(db, item_id: Optional[int]) -> str:
    if item_id is None:
        return "-"
    item = db.get(ItemCatalog, item_id)
    return item.name if item else "-"


def find_or_create_singleton_item(db, type_: str, name: str) -> ItemCatalog:
    expected_name = SINGLETON_ITEMS.get(type_)
    if expected_name is None or name != expected_name:
        raise ValueError(f'Invalid singleton item: type="{type_}", name="{name}"')
    item = item_by_name(db, name)
    if item is not None and item.type != type_:
        raise RuntimeError(f'Duplicate singleton name with wrong type: "{name}"')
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


def find_or_create_balls_item(db, color: str = "red") -> ItemCatalog:
    type_ = f"balls_{color}"
    return find_or_create_singleton_item(db, type_, SINGLETON_ITEMS[type_])


def get_or_create_base_item(db, name: str, slot: str, bonus: int = 1) -> ItemCatalog:
    item = item_by_name(db, name)
    if item is not None and (item.type != "module" or item.ship_slot != slot):
        raise RuntimeError(f'Base module name has incompatible catalog row: "{name}"')
    if item is None:
        item = _create_item(
            db,
            name=name,
            type="module",
            ship_slot=slot,
            bonus=bonus,
            cost=0,
            owner_id=None,
        )
    return item
