from typing import Optional

from models import ItemCatalog

from .constants import (
    TERRAFORM_ENERGY_COST,
    TERRAFORM_ENERGY_DISCOUNT_PER_LEVEL,
    TERRAFORM_ENERGY_MIN,
    BALL_CAPACITY_PER_LEVEL,
    BALL_PRODUCTION_PER_LEVEL,
    CLAIM_BALL_COST,
    CLAIM_COST_GROWTH,
    PRODUCTION_FULL_PLANETS,
    MODULE_UPGRADE_BASE_COST,
    MODULE_UPGRADE_FACTOR,
    MAX_SHIP_LEVEL,
    SHIP_UPGRADE_BASE_COST,
    SHIP_UPGRADE_FACTOR,
    SHIP_GENERATOR_ENERGY_PER_BONUS,
    SHIP_BATTERY_CAPACITY_PER_BONUS,
    SHIP_REPAIR_COST_PER_HP,
    SHIP_REPAIR_AWAY_MULTIPLIER,
    MODULE_ENERGY_PER_BONUS,
    ENGINE_ENERGY_PER_BONUS,
    TRAVEL_SECS_PER_UNIT,
    TRAVEL_TIME_MULTIPLIER,
)


def ball_production_rate(level: int) -> int:
    """Balls produced per second by a planet at the given level."""
    return (max(0, level or 0) + 1) * BALL_PRODUCTION_PER_LEVEL


def production_efficiency(owned: int) -> float:
    """Share of its full rate every planet of a player owning `owned` planets produces: 1 up to
    PRODUCTION_FULL_PLANETS, then sqrt(PRODUCTION_FULL_PLANETS / owned)."""
    if owned <= PRODUCTION_FULL_PLANETS:
        return 1.0
    return (PRODUCTION_FULL_PLANETS / owned) ** 0.5


def claim_cost(owned: int) -> int:
    """Balls (CLAIM_BALL_COLOR) to claim one more planet when already owning `owned`."""
    return round(CLAIM_BALL_COST * CLAIM_COST_GROWTH ** max(0, owned - 1))


def ball_capacity(level: int) -> int:
    """Maximum balls storable on a planet at the given level."""
    return (max(0, level or 0) + 1) * BALL_CAPACITY_PER_LEVEL



def upgrade_cost(base: int, current_level: int, factor: float) -> int:
    return round(base * (factor ** current_level))


def ship_upgrade_cost(current_level: int) -> int:
    # Ships start at level 1, so the first upgrade (level 1 -> 2) charges the base cost
    # exactly; each further level multiplies by SHIP_UPGRADE_FACTOR.
    return upgrade_cost(SHIP_UPGRADE_BASE_COST, max(0, current_level - 1), SHIP_UPGRADE_FACTOR)


def module_upgrade_cost(target_level: int) -> int:
    """Balls (of the upgraded colour) to raise a mounted module's colour track to `target_level`
    (1..MAX_MODULE_BONUS): MODULE_UPGRADE_BASE_COST x MODULE_UPGRADE_FACTOR^(target_level-1)."""
    if target_level <= 0:
        return 0
    return upgrade_cost(MODULE_UPGRADE_BASE_COST, target_level - 1, MODULE_UPGRADE_FACTOR)


def next_ship_upgrade_cost(current_level: int) -> Optional[int]:
    """Cost to raise a ship from `current_level` to the next level, or None at max.

    Single source of truth for the cost shown on the upgrade action; clients
    display this value rather than recomputing the formula.
    """
    if current_level >= MAX_SHIP_LEVEL:
        return None
    return ship_upgrade_cost(current_level)


def ship_repair_cost(hull: int, hp: int, at_colony: bool = True) -> int:
    """Balls to restore a ship from `hp` up to full `hull` (0 when already full).

    Single source of truth for the per-HP repair quote. Repairs made away from
    one of your own colonies cost `SHIP_REPAIR_AWAY_MULTIPLIER`× as much; pass
    `at_colony=False` to get that quote.
    """
    cost = max(0, hull - hp) * SHIP_REPAIR_COST_PER_HP
    if not at_colony:
        cost *= SHIP_REPAIR_AWAY_MULTIPLIER
    return cost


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


def module_effective_bonus(module) -> int:
    """Effective module output: simply the module level. Modules carry no colour bonuses and no live
    boost; each just levels up with its own ball colour (MODULE_UPGRADE_BALL)."""
    return max(0, _module_base_bonus(module))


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
    """Energy draw for one module: energy_per_bonus per module level."""
    if module is None:
        return 0
    return energy_per_bonus * _module_base_bonus(module)


def energy_consumption(weapon, shields, sensors, cloaking, terraform, engine, *, moving: bool) -> int:
    """Energy/second of passive module draw. Weapon, shields, sensors,
    cloaking, and terraform draw continuously while equipped; the engine draws only while moving."""
    total = (
        _module_energy_cost(weapon, MODULE_ENERGY_PER_BONUS)
        + _module_energy_cost(shields, MODULE_ENERGY_PER_BONUS)
        + _module_energy_cost(sensors, MODULE_ENERGY_PER_BONUS)
        + _module_energy_cost(cloaking, MODULE_ENERGY_PER_BONUS)
        + _module_energy_cost(terraform, MODULE_ENERGY_PER_BONUS)
    )
    if moving:
        total += _module_energy_cost(engine, ENGINE_ENERGY_PER_BONUS)
    return total


def is_powered(energy, generator, equipped_modules, weapon, shields, sensors, cloaking, terraform, engine, *,
               moving: bool) -> bool:
    """Parallel bus: powered if the battery holds charge, or the generator alone covers current
    consumption. Operates on module objects so the same check serves the game tick and the API
    response payloads."""
    if (energy or 0) > 0:
        return True
    return generator_production(generator, equipped_modules) >= energy_consumption(
        weapon, shields, sensors, cloaking, terraform, engine, moving=moving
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
    """Energy/second consumed by ship modules (passive draw; the engine only while moving)."""
    return energy_consumption(
        _module(db, ship.weapon_id),
        _module(db, ship.shields_id),
        _module(db, ship.sensors_id),
        _module(db, ship.cloaking_id),
        _module(db, ship.terraform_id),
        _module(db, ship.engine_id),
        moving=moving,
    )


def ship_powered(db, ship) -> bool:
    """Parallel bus: powered if the battery holds charge, or if the generator alone covers current
    consumption. The battery is a reserve, not a mandatory link."""
    moving = ship_is_moving(ship)
    return is_powered(
        ship.energy,
        _module(db, ship.generator_id),
        _equipped_modules(db, ship),
        _module(db, ship.weapon_id),
        _module(db, ship.shields_id),
        _module(db, ship.sensors_id),
        _module(db, ship.cloaking_id),
        _module(db, ship.terraform_id),
        _module(db, ship.engine_id),
        moving=moving,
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
    return effective_stat(db, ship.engine_id, 0)


def hop_travel_seconds(weight: int, speed: int) -> int:
    """Real-time seconds to traverse one edge of the given weight at engine speed.

    TRAVEL_TIME_MULTIPLIER scales the result here (hop-time) rather than at weight
    generation, so the stored graph weights stay untouched while every trip is sped up.
    """
    return max(1, int(weight * TRAVEL_SECS_PER_UNIT * TRAVEL_TIME_MULTIPLIER) // max(1, speed))


def terraform_step_energy(level: int) -> int:
    """Energy one terraform step costs with a terraformer of the given level: TERRAFORM_ENERGY_COST
    at level 1 (or below), minus TERRAFORM_ENERGY_DISCOUNT_PER_LEVEL per level above, floored at
    TERRAFORM_ENERGY_MIN."""
    discount = TERRAFORM_ENERGY_DISCOUNT_PER_LEVEL * max(0, int(level or 0) - 1)
    return max(TERRAFORM_ENERGY_MIN, TERRAFORM_ENERGY_COST - discount)


def effective_terraform(db, ship) -> int:
    if not ship_powered(db, ship):
        return 0
    return effective_stat(db, ship.terraform_id, 0)


def detection_tier(observer_sensors: int, target_cloaking: int) -> str:
    """intel: stats visible; contact: ship visible but stats hidden; hidden: invisible.
    Ties go to the observer: sensors at least equal to the cloak identify the ship; a cloak one level
    above the sensors leaves a contact blip, two or more hide it."""
    delta = observer_sensors - target_cloaking
    if delta >= 0:
        return "intel"
    if delta == -1:
        return "contact"
    return "hidden"
