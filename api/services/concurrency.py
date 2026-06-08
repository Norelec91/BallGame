"""Small helpers for row-level locks around mutating game actions."""

import time
from typing import Any

from models import Planet, Ship


def _obj_id(obj_or_id: Any) -> int:
    return int(getattr(obj_or_id, "id", obj_or_id))


def lock_ship(db, ship_or_id) -> Ship | None:
    """Lock and return a ship row for the current transaction."""
    ship_id = _obj_id(ship_or_id)
    return (
        db.query(Ship)
        .populate_existing()
        .filter(Ship.id == ship_id)
        .with_for_update()
        .one_or_none()
    )


def lock_planet(db, planet_or_id) -> Planet | None:
    """Lock and return a planet row for the current transaction."""
    planet_id = _obj_id(planet_or_id)
    return (
        db.query(Planet)
        .populate_existing()
        .filter(Planet.id == planet_id)
        .with_for_update()
        .one_or_none()
    )


# ── Materialize-on-acquire for request-path actions ──────────────────────────────
# Time-accrued state (ship energy + travel/arrival, planet mining + decay) is stored as a
# snapshot plus a last-*-check timestamp; the true current value is materialized lazily, only
# by the background tick or a ship/planet read. The raw lock_* helpers above return that stale
# snapshot, so a mutating action reading it directly would act on out-of-date values — and
# reject things the player has already accrued for — until the next tick or a reload. Rather
# than make every call site remember to refresh, lock_for_action is the single chokepoint: it
# locks the given rows in a deadlock-safe global order and materializes each one. The raw lock_*
# stay for internal callers (the tick and the materializers themselves) that must not recurse.
_LOCK_RANK = {Ship: 0, Planet: 1}


def _refresh_for_action(db, obj) -> None:
    """Materialize one locked row's time-accrued state, dispatched by type."""
    if isinstance(obj, Ship):
        from api.services.tick_service import update_ship_travel
        update_ship_travel(db, obj)  # energy regen + travel/arrival finalization
    elif isinstance(obj, Planet):
        from api.services.mining_service import apply_planet_mining
        from game.ticks import apply_decay
        apply_planet_mining(db, obj)  # native ball production
        apply_decay(obj, int(time.time()))  # atmosphere/temperature/level decay


def lock_for_action(db, *entities):
    """Lock the given ship/planet rows for a mutating action and materialize each one's
    time-accrued state. Locks are taken in a deadlock-safe global order (by type, then id)
    regardless of argument order; rows are returned in the SAME order they were passed (a single
    object when one entity is passed, otherwise a tuple). Pass loaded ORM objects, not bare ids —
    the type drives both the lock order and the refresh. A row that no longer exists is None."""
    locked: dict[tuple[type, int], Any] = {}
    for obj in sorted(entities, key=lambda o: (_LOCK_RANK[type(o)], _obj_id(o))):
        row = lock_ship(db, obj) if isinstance(obj, Ship) else lock_planet(db, obj)
        locked[(type(obj), _obj_id(obj))] = row
        if row is not None:
            _refresh_for_action(db, row)
    rows = tuple(locked[(type(obj), _obj_id(obj))] for obj in entities)
    return rows[0] if len(rows) == 1 else rows
