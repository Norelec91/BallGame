"""Module action service: equip/unequip modules, create items, craft and
upgrade ship modules."""
import random
import time
from dataclasses import dataclass
from typing import Optional

from fastapi import HTTPException

from game.constants import (
    MAX_MODULE_BONUS, MAX_MODULE_TOTAL_BALLS, MAX_MODULE_EXCEPTIONAL_BALLS,
    EXCEPTIONAL_CHANCE, CREATE_USABLE_ITEM_COST, CREATE_USABLE_ITEM_BALL_COLOR,
    MODULE_CRAFTING_ENABLED,
)
from game.economy import (
    craft_color_bonus, craft_color_cost, craft_red_bonus, craft_red_cost,
    ship_battery_capacity,
)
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


@dataclass
class UpgradeModuleResult:
    action: str  # "upgraded" | "created" | "craft_failed"
    slot: str
    item_id: int
    name: str
    bonus: int
    cost: int
    swapped_out: Optional[str] = None
    bonus_yellow: int = 0
    bonus_orange: int = 0
    bonus_blue:   int = 0
    bonus_green:  int = 0
    exceptional:  bool = False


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
    player-built external service via a connection token (returned for the creator to share)."""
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


def upgrade_module(
    db, ship: Ship, slot: str, name: Optional[str] = None,
    red: int = 0, yellow: int = 0, orange: int = 0, blue: int = 0, green: int = 0,
    debug: bool = False,
) -> UpgradeModuleResult:
    """Craft a new module in the given slot using balls. A name is required. Refused outright (debug
    mode included) while MODULE_CRAFTING_ENABLED is off."""
    if not MODULE_CRAFTING_ENABLED:
        raise HTTPException(status_code=403, detail="Module crafting is disabled")
    ship = lock_ship(db, ship)
    if ship is None:
        raise HTTPException(status_code=404, detail="Ship not found")
    if slot not in _SLOT_MAP:
        raise HTTPException(
            status_code=400, detail=f"Unknown slot '{slot}'; expected one of {sorted(_SLOT_MAP)}"
        )
    if name is None:
        raise HTTPException(status_code=400, detail="A module name is required; use the Forge to craft a module")
    result = _create_module(db, ship, slot, name, red=red, yellow=yellow, orange=orange, blue=blue, green=green, debug=debug)
    _publish_ship(db, ship)
    return result


def _calc_color_bonus(color: str, balls: int) -> int:
    if balls < 0:
        raise HTTPException(status_code=400, detail=f"{color} balls cannot be negative")
    if balls == 0:
        return 0
    max_balls = craft_color_cost(color, MAX_MODULE_BONUS)
    if balls > max_balls:
        raise HTTPException(
            status_code=400,
            detail=f"Too many {color} balls; max bonus is {MAX_MODULE_BONUS} (use at most {max_balls})",
        )
    return craft_color_bonus(color, balls)


def _create_module(
    db, ship: Ship, slot: str, name: str,
    red: int = 0, yellow: int = 0, orange: int = 0, blue: int = 0, green: int = 0,
    debug: bool = False,
) -> UpgradeModuleResult:
    name = name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Module name is required")
    if len(name) > ITEM_NAME_MAX_LENGTH:
        raise HTTPException(
            status_code=400,
            detail=f"Module name must be {ITEM_NAME_MAX_LENGTH} characters or fewer",
        )
    if red < craft_red_cost(1):
        raise HTTPException(
            status_code=400,
            detail=f"Minimum {craft_red_cost(1)} red balls required to craft a module",
        )

    max_red = craft_red_cost(MAX_MODULE_BONUS)
    if red > max_red:
        raise HTTPException(
            status_code=400,
            detail=f"Too many red balls; max bonus is {MAX_MODULE_BONUS} (use at most {max_red})",
        )
    bonus = craft_red_bonus(red)

    # Orange and blue ball bonuses are not defined yet: the forge rejects them so no
    # module can be crafted with those colors until their bonuses are designed.
    if orange > 0 or blue > 0:
        raise HTTPException(
            status_code=400,
            detail="Orange and blue balls are not available in the forge yet",
        )

    bonus_yellow = _calc_color_bonus('yellow', yellow)
    bonus_orange = _calc_color_bonus('orange', orange)
    bonus_blue   = _calc_color_bonus('blue',   blue)
    bonus_green  = _calc_color_bonus('green',  green)

    total_balls = red + yellow + orange + blue + green
    if total_balls > MAX_MODULE_EXCEPTIONAL_BALLS:
        raise HTTPException(
            status_code=400,
            detail=f"Total balls exceed absolute cap ({total_balls:,} > {MAX_MODULE_EXCEPTIONAL_BALLS:,})",
        )
    attempting_exceptional = total_balls > MAX_MODULE_TOTAL_BALLS

    existing = item_by_name(db, name)
    if existing is not None:
        if existing.owner_id is not None and existing.owner_id != ship.owner_id:
            raise HTTPException(status_code=400, detail=f"Name '{name}' is reserved by another player")
        if existing.ship_slot != slot or existing.bonus != bonus:
            raise HTTPException(status_code=400, detail=f"'{name}' already exists with different stats")

    free_hold = max(0, ship.hold - used_hold(db, ship))
    if free_hold <= 0:
        raise HTTPException(status_code=400, detail="No free hold space")

    if not debug:
        for color, amount in [('red', red), ('yellow', yellow), ('orange', orange), ('blue', blue), ('green', green)]:
            if amount > 0 and not pay_ship_balls(db, ship, amount, color=color):
                raise HTTPException(status_code=400, detail=f"Not enough {color} balls in hold (need {amount})")

    is_exceptional = False
    if attempting_exceptional:
        success = debug or (random.random() < EXCEPTIONAL_CHANCE)
        if not success:
            return UpgradeModuleResult(
                action="craft_failed",
                slot=slot,
                item_id=0,
                name=name,
                bonus=bonus,
                cost=total_balls,
            )
        is_exceptional = True

    if existing is None:
        item = create_item_catalog(
            db,
            name=name, type="module", ship_slot=slot,
            bonus=bonus, bonus_yellow=bonus_yellow, bonus_orange=bonus_orange,
            bonus_blue=bonus_blue, bonus_green=bonus_green,
            exceptional=is_exceptional,
            cost=red, owner_id=ship.owner_id,
        )
    else:
        item = existing
    if item.owner_id is not None and item.owner_id != ship.owner_id:
        raise HTTPException(status_code=400, detail=f"Name '{name}' is reserved by another player")
    if (
        item.ship_slot != slot
        or item.bonus != bonus
        or (item.bonus_yellow or 0) != bonus_yellow
        or (item.bonus_orange or 0) != bonus_orange
        or (item.bonus_blue or 0) != bonus_blue
        or (item.bonus_green or 0) != bonus_green
    ):
        raise HTTPException(status_code=400, detail=f"'{name}' already exists with different stats")
    adjust_ship_item(db, ship, item, 1)

    attr = _SLOT_MAP[slot]
    swapped_out = None
    current_id = getattr(ship, attr)
    if current_id is not None:
        current_item = db.get(ItemCatalog, current_id)
        if current_item:
            setattr(ship, attr, None)
            adjust_ship_item(db, ship, current_item, 1)
            adjust_ship_item(db, ship, item, -1)
            setattr(ship, attr, int(item.id))
            swapped_out = current_item.name

    record_event(db, ship.owner_id, "first_craft")

    return UpgradeModuleResult(
        action="created",
        slot=slot,
        item_id=item.id,
        name=name,
        bonus=bonus,
        cost=red,
        swapped_out=swapped_out,
        bonus_yellow=bonus_yellow,
        bonus_orange=bonus_orange,
        bonus_blue=bonus_blue,
        bonus_green=bonus_green,
        exceptional=is_exceptional,
    )
