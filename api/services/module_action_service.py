"""Module action service: equip/unequip modules, create items, craft and
upgrade ship modules."""
import time
from dataclasses import dataclass
from typing import Optional

from fastapi import HTTPException

from game.constants import CRAFT_COST_PER_BONUS, MAX_MODULE_BONUS, SLOT_BALL_COLOR
from game.economy import ship_battery_capacity
from game.naming import upgraded_item_name
from game.ticks import apply_ship_energy
from models import Item, Ship
from repositories.inventory import adjust_ship_item, pay_ship_balls, ship_item_qty
from repositories.items import item_by_name
from repositories.players import player_by_id
from repositories.ships import used_hold

def _publish_ship(ship):
    if not ship.owner_id:
        return
    try:
        from api.sse_bus import publish
        from api.services.tick_service import _ship_payload
        publish(ship.owner_id, "ship", _ship_payload(ship))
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


@dataclass
class UpgradeModuleResult:
    action: str  # "upgraded" or "created"
    slot: str
    item_id: int
    name: str
    bonus: int
    cost: int
    swapped_out: Optional[str] = None


def equip_module(db, ship: Ship, item_id: int) -> EquipResult:
    """Toggle a module: mount it if it is in the hold, or unmount it if it is
    the one currently equipped in its slot."""
    item = db.get(Item, item_id)
    if item is None:
        raise HTTPException(status_code=404, detail="Item not found")
    attr = _SLOT_MAP.get(item.ship_slot or "")
    if attr is None:
        raise HTTPException(status_code=400, detail="Item is not an equippable module")

    is_battery = item.ship_slot == "battery"
    if is_battery:
        apply_ship_energy(db, ship, int(time.time()))

    if getattr(ship, attr) == int(item.id):
        if item.ship_slot == "engine" and ship.arrival_epoch_seconds != 0:
            raise HTTPException(status_code=400, detail="Cannot unmount the engine while traveling")
        setattr(ship, attr, None)
        adjust_ship_item(db, ship, item, 1)
        if is_battery:
            ship.energy = 0
        _publish_ship(ship)
        return EquipResult(action="unmounted", slot=item.ship_slot, item_id=item.id, item_name=item.name)

    if ship_item_qty(db, ship, item) <= 0:
        raise HTTPException(status_code=400, detail="Item is not in the ship hold")

    current_id = getattr(ship, attr)
    current_item = db.get(Item, current_id) if current_id else None
    if current_item and current_item.ship_slot == "engine" and ship.arrival_epoch_seconds != 0:
        raise HTTPException(status_code=400, detail="Cannot replace the engine while traveling")
    if current_item:
        setattr(ship, attr, None)
        adjust_ship_item(db, ship, current_item, 1)
    setattr(ship, attr, int(item.id))
    adjust_ship_item(db, ship, item, -1)
    if is_battery:
        ship.energy = min(ship.energy or 0, ship_battery_capacity(db, ship))
    _publish_ship(ship)
    return EquipResult(
        action="replaced" if current_item else "mounted",
        slot=item.ship_slot,
        item_id=item.id,
        item_name=item.name,
        replaced=current_item.name if current_item else None,
    )


def create_item(db, ship: Ship, name: str, debug: bool = False) -> CreateItemResult:
    """Create a generic (non-module) item into the ship hold, paying 1 ball from the ship hold."""
    name = (name or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="Item name is required")

    existing = item_by_name(db, name)
    if existing is not None:
        if existing.ship_slot is not None:
            raise HTTPException(status_code=400, detail=f"'{name}' already exists as a module")
        if existing.owner_id is not None and existing.owner_id != ship.owner_id:
            raise HTTPException(status_code=400, detail=f"Name '{name}' is reserved by another player")

    if used_hold(db, ship) >= ship.hold:
        raise HTTPException(status_code=400, detail="No free hold space")

    cost = 1
    if not debug and not pay_ship_balls(db, ship, cost):
        raise HTTPException(status_code=400, detail=f"Not enough balls in hold (need {cost})")

    item = existing or Item(name=name, type="item", ship_slot=None, bonus=0, cost=1, owner_id=ship.owner_id)
    if existing is None:
        db.add(item)
        db.flush()
    adjust_ship_item(db, ship, item, 1)
    return CreateItemResult(item_id=item.id, name=name, cost=cost)


def upgrade_module(
    db, ship: Ship, slot: str, bonus: Optional[int] = None, name: Optional[str] = None, debug: bool = False
) -> UpgradeModuleResult:
    """Upgrade the module currently mounted in a slot, or — when bonus and name
    are given — craft a new module of that bonus and mount it."""
    if slot not in _SLOT_MAP:
        raise HTTPException(
            status_code=400, detail=f"Unknown slot '{slot}'; expected one of {sorted(_SLOT_MAP)}"
        )
    if bonus is None and name is None:
        result = _upgrade_mounted_module(db, ship, slot, debug=debug)
    elif bonus is None or not (name or "").strip():
        raise HTTPException(status_code=400, detail="Both bonus and name are required to craft a module")
    else:
        result = _create_module(db, ship, slot, bonus, name, debug=debug)
    _publish_ship(ship)
    return result


def _upgrade_mounted_module(db, ship: Ship, slot: str, debug: bool = False) -> UpgradeModuleResult:
    attr = _SLOT_MAP[slot]
    current_id = getattr(ship, attr)
    if current_id is None:
        raise HTTPException(status_code=400, detail=f"No module mounted in slot '{slot}'")
    current_item = db.get(Item, current_id)
    if current_item is None:
        raise HTTPException(status_code=400, detail="Mounted module no longer exists")
    if current_item.ship_slot != slot:
        raise HTTPException(status_code=400, detail="Mounted module does not match the slot")

    old_bonus = current_item.bonus or 0
    if old_bonus >= MAX_MODULE_BONUS:
        raise HTTPException(status_code=400, detail=f"Module already at max bonus {MAX_MODULE_BONUS}")
    new_bonus = old_bonus + 1

    player = player_by_id(db, ship.owner_id)
    username = player.username if player else "player"
    source_name = f"{current_item.name} ({username})" if current_item.owner_id is None else current_item.name
    new_name = upgraded_item_name(source_name, new_bonus)
    cost = CRAFT_COST_PER_BONUS

    existing = item_by_name(db, new_name)
    if existing is not None and existing.id != current_item.id:
        if existing.owner_id != ship.owner_id:
            raise HTTPException(status_code=400, detail=f"Name '{new_name}' is reserved by another player")
        if existing.ship_slot != slot or existing.bonus != new_bonus:
            raise HTTPException(status_code=400, detail=f"'{new_name}' already exists with different stats")

    ball_color = SLOT_BALL_COLOR.get(slot, "red")
    if not debug and not pay_ship_balls(db, ship, cost, color=ball_color):
        raise HTTPException(status_code=400, detail=f"Not enough {ball_color} balls in hold (need {cost})")

    if existing is not None and existing.id != current_item.id:
        upgraded = existing
        setattr(ship, attr, int(upgraded.id))
    elif current_item.owner_id == ship.owner_id:
        current_item.name = new_name
        current_item.bonus = new_bonus
        current_item.cost = cost
        upgraded = current_item
    else:
        upgraded = Item(name=new_name, type="module", ship_slot=slot, bonus=new_bonus, cost=cost, owner_id=ship.owner_id)
        db.add(upgraded)
        db.flush()
        setattr(ship, attr, int(upgraded.id))

    return UpgradeModuleResult(
        action="upgraded",
        slot=slot,
        item_id=upgraded.id,
        name=upgraded.name,
        bonus=new_bonus,
        cost=cost,
    )


def _create_module(db, ship: Ship, slot: str, bonus: int, name: str, debug: bool = False) -> UpgradeModuleResult:
    if bonus <= 0:
        raise HTTPException(status_code=400, detail="bonus must be positive")
    if bonus > MAX_MODULE_BONUS:
        raise HTTPException(status_code=400, detail=f"bonus cannot exceed {MAX_MODULE_BONUS}")
    name = name.strip()

    # Bonus 1 is free like the base module; only points beyond the first are paid.
    cost = (bonus - 1) * CRAFT_COST_PER_BONUS

    existing = item_by_name(db, name)
    if existing is not None:
        if existing.owner_id is not None and existing.owner_id != ship.owner_id:
            raise HTTPException(status_code=400, detail=f"Name '{name}' is reserved by another player")
        if existing.ship_slot != slot or existing.bonus != bonus:
            raise HTTPException(status_code=400, detail=f"'{name}' already exists with different stats")

    if used_hold(db, ship) >= ship.hold:
        raise HTTPException(status_code=400, detail="No free hold space")
    ball_color = SLOT_BALL_COLOR.get(slot, "red")
    if not debug and not pay_ship_balls(db, ship, cost, color=ball_color):
        raise HTTPException(status_code=400, detail=f"Not enough {ball_color} balls in hold (need {cost})")

    item = existing or Item(name=name, type="module", ship_slot=slot, bonus=bonus, cost=cost, owner_id=ship.owner_id)
    if existing is None:
        db.add(item)
        db.flush()
    adjust_ship_item(db, ship, item, 1)

    attr = _SLOT_MAP[slot]
    swapped_out = None
    current_id = getattr(ship, attr)
    if current_id is not None:
        current_item = db.get(Item, current_id)
        if current_item:
            setattr(ship, attr, None)
            adjust_ship_item(db, ship, current_item, 1)
            adjust_ship_item(db, ship, item, -1)
            setattr(ship, attr, int(item.id))
            swapped_out = current_item.name

    return UpgradeModuleResult(
        action="created",
        slot=slot,
        item_id=item.id,
        name=name,
        bonus=bonus,
        cost=cost,
        swapped_out=swapped_out,
    )
