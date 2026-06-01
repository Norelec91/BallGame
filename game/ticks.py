from collections import namedtuple

from models import Planet, Ship

from .biology import clamp_bio_to_level
from .economy import (
    _equipped_modules,
    ship_battery_capacity,
    ship_energy_consumption,
    ship_generator_production,
    ship_is_moving,
)
from .planets import calculate_level


def apply_ship_energy(db, ship: Ship, now: int):
    """Like apply_planet_energy, but for the ship: the engine consumes only while moving."""
    if ship.last_energy_check == 0:
        ship.last_energy_check = now
        return
    elapsed = now - ship.last_energy_check
    if elapsed <= 0:
        return
    production = ship_generator_production(db, ship)
    consumption = ship_energy_consumption(db, ship, moving=ship_is_moving(ship))
    cap = ship_battery_capacity(db, ship)
    # Parallel bus: the generator powers the modules directly; only the surplus or
    # deficit flows in/out of the battery. If it can't sustain them, modules drop.
    powered_at_start = (ship.energy or 0) > 0 or production >= consumption
    drain = consumption if powered_at_start else 0
    ship.energy = max(0, min(cap, (ship.energy or 0) + (production - drain) * elapsed))
    ship.last_energy_check = now


def apply_regen(ship: Ship, now: int, db=None):
    if ship.last_regen_check == 0:
        ship.last_regen_check = now
        return
    minutes_elapsed = (now - ship.last_regen_check) // 60
    if minutes_elapsed <= 0:
        return
    if ship.hp < ship.hull:
        green_bonus = sum((m.bonus_green or 0) for m in _equipped_modules(db, ship)) if db else 0
        ship.hp = min(ship.hull, ship.hp + (ship.level + green_bonus) * minutes_elapsed)
    ship.last_regen_check += minutes_elapsed * 60


DecayChange = namedtuple(
    "DecayChange",
    "old_atmosphere new_atmosphere old_temperature new_temperature "
    "old_level new_level old_stability new_stability",
)


def apply_decay(planet: Planet, now: int):
    """Apply planet decay. Return DecayChange when atmosphere, temperature, level,
    or stability changed; otherwise return None."""
    if planet.level <= planet.stability:
        planet.last_decay_check = now
        return None
    elapsed = now - planet.last_decay_check
    steps = elapsed // (15 * 60)
    if steps <= 0:
        return None
    old_atmosphere = planet.atmosphere
    old_temperature = planet.temperature
    old_level = planet.level
    old_stability = planet.stability
    atmosphere, temperature = planet.atmosphere, planet.temperature
    if atmosphere < planet.start_atmosphere:
        atmosphere = min(planet.start_atmosphere, atmosphere + steps)
    elif atmosphere > planet.start_atmosphere:
        atmosphere = max(planet.start_atmosphere, atmosphere - steps)
    if temperature < planet.start_temperature:
        temperature = min(planet.start_temperature, temperature + steps)
    elif temperature > planet.start_temperature:
        temperature = max(planet.start_temperature, temperature - steps)
    planet.atmosphere, planet.temperature = atmosphere, temperature
    planet.last_decay_check += steps * 15 * 60
    new_level = calculate_level(atmosphere, temperature)
    planet.level = new_level
    clamp_bio_to_level(planet, new_level)
    if (
        atmosphere == old_atmosphere
        and temperature == old_temperature
        and new_level == old_level
        and planet.stability == old_stability
    ):
        return None
    return DecayChange(
        old_atmosphere, atmosphere,
        old_temperature, temperature,
        old_level, new_level,
        old_stability, planet.stability,
    )
