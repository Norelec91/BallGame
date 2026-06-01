from typing import Optional

from models import ItemCatalog

from .constants import (
    BALL_CAPACITY_PER_STABILITY,
    BALL_PRODUCTION_PER_STABILITY,
    SHIP_UPGRADE_BASE_COST,
    SHIP_UPGRADE_FACTOR,
    SHIP_GENERATOR_ENERGY_PER_BONUS,
    SHIP_BATTERY_CAPACITY_PER_BONUS,
    MODULE_ENERGY_PER_BONUS,
    ENGINE_ENERGY_PER_BONUS,
)


def ball_production_rate(stability: int) -> int:
    """Balls produced per second by a planet at the given stability level."""
    return (max(0, stability) + 1) * BALL_PRODUCTION_PER_STABILITY


def ball_capacity(stability: int) -> int:
    """Maximum balls storable on a planet at the given stability level."""
    return (max(0, stability) + 1) * BALL_CAPACITY_PER_STABILITY



def upgrade_cost(base: int, current_level: int, factor: float) -> int:
    return round(base * (factor ** current_level))


def ship_upgrade_cost(current_level: int) -> int:
    return upgrade_cost(SHIP_UPGRADE_BASE_COST, current_level, SHIP_UPGRADE_FACTOR)


def apply_ship_upgrade(ship) -> None:
    """Raise the ship one level, scaling hull, hold, and HP proportionally."""
    old_hull = ship.hull
    ship.level += 1
    ship.hull = 1000 * ship.level
    ship.hold = 10000 * ship.level
    ship.hp = max(1, round(ship.hp * ship.hull / old_hull))


def ship_generator_production(db, ship) -> int:
    """Energy/second produced by the ship generator module plus yellow bonuses from all modules."""
    base = effective_stat(db, ship.generator_id, 0) * SHIP_GENERATOR_ENERGY_PER_BONUS
    yellow = sum((m.bonus_yellow or 0) for m in _equipped_modules(db, ship))
    return base + yellow * SHIP_GENERATOR_ENERGY_PER_BONUS


def ship_battery_capacity(db, ship) -> int:
    """Maximum energy stored in the ship battery module."""
    return effective_stat(db, ship.battery_id, 0) * SHIP_BATTERY_CAPACITY_PER_BONUS


def ship_is_moving(ship) -> bool:
    """The engine draws energy only while the ship is actively traveling: not when
    idle at a node, and not when paused (stranded) mid-arc."""
    return bool(ship.arrival_epoch_seconds) and not ship.paused_epoch_seconds


def ship_energy_consumption(db, ship, *, moving: bool) -> int:
    """Energy/second consumed by ship modules. The engine consumes only while moving."""
    total = MODULE_ENERGY_PER_BONUS * (
        effective_stat(db, ship.sensors_id, 0)
        + effective_stat(db, ship.cloaking_id, 0)
        + effective_stat(db, ship.terraform_id, 0)
    )
    if moving:
        total += ENGINE_ENERGY_PER_BONUS * effective_stat(db, ship.engine_id, 0)
    return total


def ship_powered(db, ship) -> bool:
    """Parallel bus: powered if the battery holds charge, or if the generator alone
    covers current consumption. The battery is a reserve, not a mandatory link."""
    if (ship.energy or 0) > 0:
        return True
    return ship_generator_production(db, ship) >= ship_energy_consumption(db, ship, moving=ship_is_moving(ship))


def effective_stat(db, slot_id: Optional[int], base: int) -> int:
    if slot_id is None:
        return base
    item = db.get(ItemCatalog, slot_id)
    return (base + item.bonus) if item else base


_SLOT_ID_ATTRS = [
    'generator_id', 'battery_id', 'engine_id', 'terraform_id',
    'weapon_id', 'shields_id', 'sensors_id', 'cloaking_id',
]


def _equipped_modules(db, ship):
    """Return all equipped module ItemCatalog objects for the ship."""
    items = []
    for attr in _SLOT_ID_ATTRS:
        item_id = getattr(ship, attr, None)
        if item_id:
            m = db.get(ItemCatalog, item_id)
            if m:
                items.append(m)
    return items


def effective_attack(db, ship) -> int:
    if not ship_powered(db, ship):
        return 0
    base = effective_stat(db, ship.weapon_id, 0)
    orange = sum((m.bonus_orange or 0) for m in _equipped_modules(db, ship) if m.ship_slot != 'shields')
    return base + orange


def effective_defense(db, ship) -> int:
    if not ship_powered(db, ship):
        return 0
    base = effective_stat(db, ship.shields_id, 0)
    orange = sum((m.bonus_orange or 0) for m in _equipped_modules(db, ship) if m.ship_slot != 'weapon')
    return base + orange


def effective_sensors(db, ship) -> int:
    if not ship_powered(db, ship):
        return 0
    return effective_stat(db, ship.sensors_id, 0)


def effective_cloaking(db, ship) -> int:
    if not ship_powered(db, ship):
        return 0
    return effective_stat(db, ship.cloaking_id, 0)


def engine_speed(db, ship) -> int:
    base = effective_stat(db, ship.engine_id, 0)
    if base == 0:
        return 0  # no engine mounted → can't move regardless of blue bonuses
    blue = sum((m.bonus_blue or 0) for m in _equipped_modules(db, ship))
    return base + blue


def effective_terraform(db, ship) -> int:
    if not ship_powered(db, ship):
        return 0
    return effective_stat(db, ship.terraform_id, 0)


def detection_tier(observer_sensors: int, target_cloaking: int) -> str:
    """intel: stats visible; contact: ship visible but stats hidden; hidden: invisible."""
    delta = observer_sensors - target_cloaking
    if delta >= 1:
        return "intel"
    if delta == 0:
        return "contact"
    return "hidden"
