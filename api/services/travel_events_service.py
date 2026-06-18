"""Random in-travel events for player ships.

Rolled at most once per ship per tick, when a hop completes mid-journey (see tick_service). Player ships
only — NPCs (negative ids) never roll. Hazards are skipped for novice-protected players; only the salvage
boon can fire for them. Modules mitigate: sensors give a chance to avoid a hazard outright, shields reduce
hull damage / energy drain, the engine shortens a breakdown delay. All magnitudes are tunable in
game/constants.py.
"""
import random

from game.constants import (
    TRAVEL_EVENT_CHANCE,
    TRAVEL_ASTEROID_HULL_FRAC,
    TRAVEL_IONSTORM_ENERGY_FRAC,
    TRAVEL_BREAKDOWN_DELAY_SECS,
    TRAVEL_WRECK_BALLS,
    TRAVEL_SENSORS_AVOID_PER_BONUS,
    TRAVEL_SHIELDS_MITIGATE_PER_BONUS,
    TRAVEL_ENGINE_MITIGATE_PER_BONUS,
    TRAVEL_MITIGATE_CAP,
)
from game.economy import module_effective_bonus, ship_battery_capacity
from game.protection import is_novice_protected
from models import ItemCatalog
from repositories.inventory import adjust_ship_item
from repositories.items import find_or_create_balls_item
from repositories.ships import used_hold
from repositories.notifications import add_notification
from api import notification_messages as msg


def _slot_bonus(db, catalog_id) -> int:
    """Effective bonus of the module in a ship slot (0 when the slot is empty)."""
    return module_effective_bonus(db.get(ItemCatalog, catalog_id)) if catalog_id else 0


def _sensors_avoided(db, ship) -> bool:
    chance = min(TRAVEL_MITIGATE_CAP, _slot_bonus(db, ship.sensors_id) * TRAVEL_SENSORS_AVOID_PER_BONUS)
    return random.random() < chance


def _shield_factor(db, ship) -> float:
    """Multiplier (<=1) applied to hazard magnitude after shields mitigation."""
    return 1.0 - min(TRAVEL_MITIGATE_CAP, _slot_bonus(db, ship.shields_id) * TRAVEL_SHIELDS_MITIGATE_PER_BONUS)


def _asteroids(db, ship, owner, now) -> None:
    if _sensors_avoided(db, ship):
        add_notification(db, owner.id, msg.travel_hazard_avoided(ship.name, "an asteroid field"))
        return
    dmg = int(round((ship.hull or 0) * TRAVEL_ASTEROID_HULL_FRAC * _shield_factor(db, ship)))
    if dmg <= 0:
        return
    ship.hp = max(1, (ship.hp or 0) - dmg)   # an event never destroys the ship
    add_notification(db, owner.id, msg.travel_asteroids(ship.name, dmg))


def _ion_storm(db, ship, owner, now) -> None:
    if _sensors_avoided(db, ship):
        add_notification(db, owner.id, msg.travel_hazard_avoided(ship.name, "an ion storm"))
        return
    drain = int(round(ship_battery_capacity(db, ship) * TRAVEL_IONSTORM_ENERGY_FRAC * _shield_factor(db, ship)))
    before = ship.energy or 0
    ship.energy = max(0, before - drain)
    if before - ship.energy > 0:
        add_notification(db, owner.id, msg.travel_ion_storm(ship.name, before - ship.energy))


def _breakdown(db, ship, owner, now) -> None:
    reduce = min(TRAVEL_MITIGATE_CAP, _slot_bonus(db, ship.engine_id) * TRAVEL_ENGINE_MITIGATE_PER_BONUS)
    delay = int(round(TRAVEL_BREAKDOWN_DELAY_SECS * (1.0 - reduce)))
    if delay <= 0 or not ship.arrival_epoch_seconds:
        return
    ship.arrival_epoch_seconds += delay
    if ship.final_arrival_epoch_seconds:
        ship.final_arrival_epoch_seconds += delay
    add_notification(db, owner.id, msg.travel_engine_fault(ship.name, max(1, delay // 60)))


def _salvage(db, ship, owner, now) -> None:
    free = max(0, (ship.hold or 0) - used_hold(db, ship))
    amount = min(TRAVEL_WRECK_BALLS, free)
    if amount <= 0:
        add_notification(db, owner.id, msg.travel_salvage_hold_full(ship.name))
        return
    adjust_ship_item(db, ship, find_or_create_balls_item(db, "red"), amount)
    add_notification(db, owner.id, msg.travel_salvage(ship.name, amount))


def maybe_roll_travel_event(db, ship, owner, now) -> None:
    """Maybe trigger one random event for a player ship that just completed an in-journey hop."""
    if owner is None or owner.id <= 0:   # NPCs live in the negative id space — never roll
        return
    if random.random() >= TRAVEL_EVENT_CHANCE:
        return
    pool = [_salvage]                    # the salvage boon is always eligible
    if not is_novice_protected(owner):   # hazards only once past novice protection
        pool += [_asteroids, _ion_storm, _breakdown]
    random.choice(pool)(db, ship, owner, now)
