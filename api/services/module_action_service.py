"""Module action service: equip/unequip modules, create terminal items, and upgrade mounted
ship modules in place."""
import time
from dataclasses import dataclass
from typing import Optional

from fastapi import HTTPException

from game.constants import (
    MAX_MODULE_BONUS, CREATE_USABLE_ITEM_COST, CREATE_USABLE_ITEM_BALL_COLOR, FORGE_ENABLED, MODULE_UPGRADE_BALL,
)
from game.economy import module_upgrade_cost, ship_battery_capacity
from game.ticks import apply_ship_energy
from models import Item, ItemCatalog, Ship
from api.services.after_commit import publish_after_commit
from api.services.concurrency import lock_ship
from api.schemas.limits import ITEM_NAME_MAX_LENGTH
from repositories.events import record_event
from repositories.inventory import adjust_ship_item, pay_ship_balls
from repositories.items import create_item_catalog, item_by_name
from repositories.terminals import get_or_create_terminal
from repositories.ships import used_hold

def _publish_ship(db, ship):
    if not ship.owner_id:
        return
    try:
        from api.services.tick_service import _ship_payload

        publish_after_commit(db, ship.owner_id, "ship", _ship_payload(db, ship))
    except Exception:
        pass


_SLOT_MAP = {
    "generator": "generator_id",
    "battery": "battery_id",
    "engine": "engine_id",
    "terraform": "terraform_id",
    "weapon": "weapon_id",
    "shields": "shields_id",
    "sensors": "sensors_id",
    "cloaking": "cloaking_id",
}


@dataclass
class EquipResult:
    action: str  # "mounted", "unmounted", "replaced"
    slot: str
    item_id: int
    item_name: str
    replaced: Optional[str] = None


@dataclass
class CreateItemResult:
    item_id: int
    name: str
    cost: int
    token: str


def _slot_attr_or_400(slot: Optional[str]) -> str:
    attr = _SLOT_MAP.get(slot or "")
    if attr is None:
        raise HTTPException(status_code=400, detail="Item is not an equippable module")
    return attr


def _stow_module(db, ship: Ship, catalog: ItemCatalog, stored_energy: int) -> None:
    """Put a just-unequipped module into the hold as its own instance, carrying its
    per-instance state (battery charge). Never merges, so each keeps its own state."""
    db.add(Item(catalog_id=catalog.id, ship_id=ship.id, owner_id=ship.owner_id,
                quantity=1, stored_energy=stored_energy))


def equip_module(db, ship: Ship, item_id: Optional[int] = None, slot: Optional[str] = None) -> EquipResult:
    """Equip a specific hold instance (item_id = an Item row), or unequip a slot."""
    ship = lock_ship(db, ship)
    if ship is None:
        raise HTTPException(status_code=404, detail="Ship not found")
    if slot is not None:
        return _unequip_slot(db, ship, slot)
    if item_id is None:
        raise HTTPException(status_code=400, detail="item_id or slot is required")
    return _equip_instance(db, ship, item_id)


def _unequip_slot(db, ship: Ship, slot: str) -> EquipResult:
    attr = _slot_attr_or_400(slot)
    catalog_id = getattr(ship, attr)
    if catalog_id is None:
        raise HTTPException(status_code=400, detail="No module equipped in that slot")
    catalog = db.get(ItemCatalog, catalog_id)
    is_battery = slot == "battery"
    energy = 0
    if is_battery:
        apply_ship_energy(db, ship, int(time.time()))
        energy = ship.energy or 0
        ship.energy = 0
    setattr(ship, attr, None)
    _stow_module(db, ship, catalog, energy)
    _publish_ship(db, ship)
    return EquipResult(action="unmounted", slot=slot, item_id=catalog.id, item_name=catalog.name)


def _equip_instance(db, ship: Ship, holding_id: int) -> EquipResult:
    holding = db.query(Item).filter(Item.id == holding_id).with_for_update().one_or_none()
    if holding is None or holding.ship_id != ship.id:
        raise HTTPException(status_code=400, detail="Item is not in the ship hold")
    catalog = db.get(ItemCatalog, holding.catalog_id)
    attr = _slot_attr_or_400(catalog.ship_slot if catalog else None)
    is_battery = catalog.ship_slot == "battery"
    if is_battery:
        apply_ship_energy(db, ship, int(time.time()))

    # Unequip whatever currently occupies the slot, stowing its state.
    current_id = getattr(ship, attr)
    current_catalog = db.get(ItemCatalog, current_id) if current_id else None
    if current_catalog is not None:
        _stow_module(db, ship, current_catalog, (ship.energy or 0) if is_battery else 0)
        setattr(ship, attr, None)

    # Consume one unit from the chosen hold instance.
    src_energy = holding.stored_energy or 0
    if holding.quantity > 1:
        holding.quantity -= 1
    else:
        db.delete(holding)

    setattr(ship, attr, catalog.id)
    if is_battery:
        ship.energy = min(src_energy, ship_battery_capacity(db, ship))
    _publish_ship(db, ship)
    return EquipResult(
        action="replaced" if current_catalog else "mounted",
        slot=catalog.ship_slot,
        item_id=catalog.id,
        item_name=catalog.name,
        replaced=current_catalog.name if current_catalog else None,
    )


def create_item(db, ship: Ship, name: str, debug: bool = False) -> CreateItemResult:
    """Create a usable 'terminal' item into the ship hold, paying purple balls. The item is bound to a
    player-built external service via a connection token (returned for the creator to share). Refused
    outright (debug mode included) while FORGE_ENABLED is off."""
    if not FORGE_ENABLED:
        raise HTTPException(status_code=403, detail="The Forge is disabled")
    ship = lock_ship(db, ship)
    if ship is None:
        raise HTTPException(status_code=404, detail="Ship not found")
    name = (name or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="Item name is required")
    if len(name) > ITEM_NAME_MAX_LENGTH:
        raise HTTPException(
            status_code=400,
            detail=f"Item name must be {ITEM_NAME_MAX_LENGTH} characters or fewer",
        )

    existing = item_by_name(db, name)
    if existing is not None:
        if existing.ship_slot is not None:
            raise HTTPException(status_code=400, detail=f"'{name}' already exists as a module")
        if existing.owner_id is not None and existing.owner_id != ship.owner_id:
            raise HTTPException(status_code=400, detail=f"Name '{name}' is reserved by another player")

    free_hold = max(0, ship.hold - used_hold(db, ship))
    if free_hold <= 0:
        raise HTTPException(status_code=400, detail="No free hold space")

    cost = CREATE_USABLE_ITEM_COST
    if not debug and not pay_ship_balls(db, ship, cost, CREATE_USABLE_ITEM_BALL_COLOR):
        raise HTTPException(status_code=400, detail=f"Not enough purple balls in hold (need {cost})")

    if existing is None:
        item = create_item_catalog(db, name=name, type="terminal", ship_slot=None, bonus=0, cost=cost, usable=True, owner_id=ship.owner_id)
    else:
        item = existing
    if item.ship_slot is not None:
        raise HTTPException(status_code=400, detail=f"'{name}' already exists as a module")
    if item.owner_id is not None and item.owner_id != ship.owner_id:
        raise HTTPException(status_code=400, detail=f"Name '{name}' is reserved by another player")
    terminal = get_or_create_terminal(db, item.id, ship.owner_id)
    adjust_ship_item(db, ship, item, 1)
    return CreateItemResult(item_id=item.id, name=name, cost=cost, token=terminal.token)


# Display label of each slot in the generated names of Ship-tab upgraded modules.
_SLOT_LABELS = {
    "generator": "Generator",
    "battery": "Battery",
    "engine": "Engine",
    "terraform": "Terraformer",
    "weapon": "Weapon",
    "shields": "Shields",
    "sensors": "Sensors",
    "cloaking": "Cloaking",
}


@dataclass
class MountedUpgradeResult:
    slot: str
    color: str
    level: int
    cost: int
    item_id: int
    name: str
    previous: str


def upgrade_mounted_module(db, ship: Ship, slot: str, debug: bool = False) -> MountedUpgradeResult:
    """Raise the module mounted in `slot` by one level, paying module_upgrade_cost(new level) balls of
    the slot's own colour (MODULE_UPGRADE_BALL) from the hold. The module transforms in place: the slot
    is re-pointed to the shared catalog row "<Slot> Mk<level>" (created on first use), so the hold is
    untouched and the old row stays for any other ship still mounting it."""
    ship = lock_ship(db, ship)
    if ship is None:
        raise HTTPException(status_code=404, detail="Ship not found")
    if slot not in _SLOT_MAP:
        raise HTTPException(
            status_code=400, detail=f"Unknown slot '{slot}'; expected one of {sorted(_SLOT_MAP)}"
        )
    attr = _SLOT_MAP[slot]
    current_id = getattr(ship, attr)
    current = db.get(ItemCatalog, current_id) if current_id is not None else None
    if current is None:
        raise HTTPException(status_code=400, detail=f"No module installed in the {slot} slot")

    level = int(current.bonus or 0) + 1
    if level > MAX_MODULE_BONUS:
        raise HTTPException(status_code=400, detail=f"Module is already at max level {MAX_MODULE_BONUS}")

    color = MODULE_UPGRADE_BALL[slot]
    cost = module_upgrade_cost(level)
    if not debug and not pay_ship_balls(db, ship, cost, color=color):
        raise HTTPException(status_code=400, detail=f"Not enough {color} balls in hold (need {cost:,})")

    name = f"{_SLOT_LABELS[slot]} Mk{level}"
    item = item_by_name(db, name)
    if item is None:
        item = create_item_catalog(
            db, name=name, type="module", ship_slot=slot, bonus=level, cost=cost, owner_id=None,
        )
    if item.ship_slot != slot or int(item.bonus or 0) != level:
        raise HTTPException(status_code=409, detail=f"'{name}' already exists with different stats")

    # Settle energy at the old loadout's rates before the stats change (generator output, battery
    # capacity and per-module draw all depend on it).
    apply_ship_energy(db, ship, int(time.time()))
    setattr(ship, attr, int(item.id))
    if slot == "battery":
        ship.energy = min(ship.energy or 0, ship_battery_capacity(db, ship))
    record_event(db, ship.owner_id, "first_module_upgrade")
    _publish_ship(db, ship)
    return MountedUpgradeResult(
        slot=slot, color=color, level=level, cost=cost,
        item_id=int(item.id), name=name, previous=current.name,
    )


