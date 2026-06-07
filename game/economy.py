import math
from typing import Optional

from models import ItemCatalog

from .constants import (
    BALL_CAPACITY_PER_STABILITY,
    BALL_PRODUCTION_PER_STABILITY,
    CRAFT_BLUE_PER_BONUS,
    CRAFT_GREEN_PER_BONUS,
    CRAFT_ORANGE_PER_BONUS,
    CRAFT_RED_PER_BONUS,
    CRAFT_RED_FACTOR,
    CRAFT_YELLOW_PER_BONUS,
    MAX_MODULE_BONUS,
    MAX_SHIP_LEVEL,
    SHIP_UPGRADE_BASE_COST,
    SHIP_UPGRADE_FACTOR,
    SHIP_GENERATOR_ENERGY_PER_BONUS,
    SHIP_BATTERY_CAPACITY_PER_BONUS,
    SHIP_REPAIR_COST_PER_HP,
    MODULE_ENERGY_PER_BONUS,
    ENGINE_ENERGY_PER_BONUS,
    MODULE_GREEN_MULTIPLIER_PER_BONUS,
    MODULE_BLUE_OVERCLOCK_PER_BONUS,
    TRAVEL_SECS_PER_UNIT,
    TRAVEL_TIME_MULTIPLIER,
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
    # Ships start at level 1, so the first upgrade (level 1 -> 2) charges the base cost
    # exactly; each further level multiplies by SHIP_UPGRADE_FACTOR.
    return upgrade_cost(SHIP_UPGRADE_BASE_COST, max(0, current_level - 1), SHIP_UPGRADE_FACTOR)


CRAFT_COLOR_BASES = {
    "red": CRAFT_RED_PER_BONUS,
    "yellow": CRAFT_YELLOW_PER_BONUS,
    "orange": CRAFT_ORANGE_PER_BONUS,
    "blue": CRAFT_BLUE_PER_BONUS,
    "green": CRAFT_GREEN_PER_BONUS,
}


def craft_color_cost(color: str, bonus: int) -> int:
    """Balls for colored forge bonus level `bonus` (1..MAX_MODULE_BONUS)."""
    if bonus <= 0:
        return 0
    return upgrade_cost(CRAFT_COLOR_BASES[color], bonus - 1, CRAFT_RED_FACTOR)


def craft_color_bonus(color: str, balls: int) -> int:
    """Highest colored forge bonus affordable with `balls`, capped at MAX_MODULE_BONUS."""
    bonus = 0
    while bonus < MAX_MODULE_BONUS and balls >= craft_color_cost(color, bonus + 1):
        bonus += 1
    return bonus


def craft_red_cost(bonus: int) -> int:
    """Red balls to forge a module at red-bonus level `bonus` (1..MAX_MODULE_BONUS).
    Geometric like ship upgrades: base × factor^(bonus-1)."""
    return craft_color_cost("red", bonus)


def craft_red_bonus(red: int) -> int:
    """Highest red-bonus level affordable with `red` balls (0 below the first tier),
    capped at MAX_MODULE_BONUS."""
    return craft_color_bonus("red", red)


def next_ship_upgrade_cost(current_level: int) -> Optional[int]:
    """Cost to raise a ship from `current_level` to the next level, or None at max.

    Single source of truth for the cost shown on the upgrade action; clients
    display this value rather than recomputing the formula.
    """
    if current_level >= MAX_SHIP_LEVEL:
        return None
    return ship_upgrade_cost(current_level)


def ship_repair_cost(hull: int, hp: int) -> int:
    """Balls to restore a ship from `hp` up to full `hull` (0 when already full).

    Single source of truth for the repair quote; clients display this value
    rather than recomputing the formula.
    """
    return max(0, hull - hp) * SHIP_REPAIR_COST_PER_HP


def apply_ship_upgrade(ship) -> None:
    """Raise the ship one level, scaling hull, hold, and HP proportionally."""
    old_hull = ship.hull
    ship.level += 1
    ship.hull = 1000 * ship.level
    ship.hold = 10000 * ship.level * 2
    ship.hp = max(1, round(ship.hp * ship.hull / old_hull))


def _module_base_bonus(module) -> int:
    """Red/base bonus of an equipped module object, or 0 when the slot is empty."""
    return module.bonus if module else 0


def _round_bonus(value: float) -> int:
    """Round half-up so Python and the webapp preview agree on integer stats."""
    return int(math.floor(value + 0.5))


def module_effective_bonus(module) -> int:
    """Effective module output after green amplification and blue overclock."""
    base = _module_base_bonus(module)
    if base <= 0:
        return 0
    green = getattr(module, "bonus_green", 0) or 0
    blue = getattr(module, "bonus_blue", 0) or 0
    green_mult = 1 + green * MODULE_GREEN_MULTIPLIER_PER_BONUS
    overclock_mult = 1 + blue * MODULE_BLUE_OVERCLOCK_PER_BONUS
    return max(base, _round_bonus(base * green_mult * overclock_mult))


def _module_overclock_energy_cost(module) -> int:
    """Extra energy strain from blue overclock."""
    if module is None:
        return 0
    blue = getattr(module, "bonus_blue", 0) or 0
    return max(0, blue)


def generator_production(generator, equipped_modules) -> int:
    """Energy/second from the generator module's effective output.

    Operates on module objects (ORM ItemCatalog or serialized ItemResponse), so the
    same formula serves the game tick, combat, and the API response payloads.
    """
    return module_effective_bonus(generator) * SHIP_GENERATOR_ENERGY_PER_BONUS


def battery_capacity(battery) -> int:
    """Maximum energy stored in the ship battery module."""
    return module_effective_bonus(battery) * SHIP_BATTERY_CAPACITY_PER_BONUS


def _module_energy_cost(module, energy_per_bonus: int) -> int:
    """Energy draw for one module after yellow efficiency and overclock strain."""
    if module is None:
        return 0
    base = energy_per_bonus * _module_base_bonus(module)
    yellow = getattr(module, "bonus_yellow", 0) or 0
    return max(0, base - yellow) + _module_overclock_energy_cost(module)


def energy_consumption(sensors, cloaking, terraform, engine, *, moving: bool) -> int:
    """Energy/second consumed by ship modules; yellow bonuses reduce module draw."""
    total = (
        _module_energy_cost(sensors, MODULE_ENERGY_PER_BONUS)
        + _module_energy_cost(cloaking, MODULE_ENERGY_PER_BONUS)
        + _module_energy_cost(terraform, MODULE_ENERGY_PER_BONUS)
    )
    if moving:
        total += _module_energy_cost(engine, ENGINE_ENERGY_PER_BONUS)
    return total


def is_powered(energy, generator, equipped_modules, sensors, cloaking, terraform, engine, *, moving: bool) -> bool:
    """Parallel bus: powered if the battery holds charge, or the generator alone
    covers current consumption. Operates on module objects so the same check
    serves the game tick (`ship_powered`) and the API response payloads."""
    if (energy or 0) > 0:
        return True
    return generator_production(generator, equipped_modules) >= energy_consumption(
        sensors, cloaking, terraform, engine, moving=moving
    )


def effective_attack_value(weapon, equipped_modules, *, powered: bool) -> int:
    """Attack rating: effective weapon output; 0 when unpowered."""
    if not powered:
        return 0
    return module_effective_bonus(weapon)


def effective_defense_value(shields, equipped_modules, *, powered: bool) -> int:
    """Defense rating: effective shield output; 0 when unpowered."""
    if not powered:
        return 0
    return module_effective_bonus(shields)


def ship_generator_production(db, ship) -> int:
    """Energy/second produced by the ship generator module."""
    return generator_production(_module(db, ship.generator_id), _equipped_modules(db, ship))


def ship_battery_capacity(db, ship) -> int:
    """Maximum energy stored in the ship battery module."""
    return battery_capacity(_module(db, ship.battery_id))


def ship_is_moving(ship) -> bool:
    """The engine draws energy only while the ship is actively traveling: not when
    idle at a node, and not when paused (stranded) mid-arc."""
    return bool(ship.arrival_epoch_seconds) and not ship.paused_epoch_seconds


def ship_energy_consumption(db, ship, *, moving: bool) -> int:
    """Energy/second consumed by ship modules after yellow discounts."""
    return energy_consumption(
        _module(db, ship.sensors_id),
        _module(db, ship.cloaking_id),
        _module(db, ship.terraform_id),
        _module(db, ship.engine_id),
        moving=moving,
    )


def ship_powered(db, ship) -> bool:
    """Parallel bus: powered if the battery holds charge, or if the generator alone
    covers current consumption. The battery is a reserve, not a mandatory link."""
    return is_powered(
        ship.energy,
        _module(db, ship.generator_id),
        _equipped_modules(db, ship),
        _module(db, ship.sensors_id),
        _module(db, ship.cloaking_id),
        _module(db, ship.terraform_id),
        _module(db, ship.engine_id),
        moving=ship_is_moving(ship),
    )


def _module(db, slot_id: Optional[int]):
    """Load an equipped module's ItemCatalog by slot id, or None when the slot is empty."""
    return db.get(ItemCatalog, slot_id) if slot_id else None


def effective_stat(db, slot_id: Optional[int], base: int) -> int:
    if slot_id is None:
        return base
    item = db.get(ItemCatalog, slot_id)
    return (base + module_effective_bonus(item)) if item else base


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
    return effective_attack_value(
        _module(db, ship.weapon_id),
        _equipped_modules(db, ship),
        powered=ship_powered(db, ship),
    )


def effective_defense(db, ship) -> int:
    return effective_defense_value(
        _module(db, ship.shields_id),
        _equipped_modules(db, ship),
        powered=ship_powered(db, ship),
    )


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
        return 0
    orange = sum((m.bonus_orange or 0) for m in _equipped_modules(db, ship))
    return base + orange


def hop_travel_seconds(weight: int, speed: int) -> int:
    """Real-time seconds to traverse one edge of the given weight at engine speed.

    TRAVEL_TIME_MULTIPLIER scales the result here (hop-time) rather than at weight
    generation, so the stored graph weights stay untouched while every trip is sped up.
    """
    return max(1, int(weight * TRAVEL_SECS_PER_UNIT * TRAVEL_TIME_MULTIPLIER) // max(1, speed))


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
