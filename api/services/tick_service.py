"""Background tick: ball production, planet decay, ship movement/regeneration/energy,
and arrival detection.

Scheduled by api/scheduler.py. State changes are persisted as notification rows.
"""
import logging
import time

from sqlalchemy import text

from database import get_db, get_engine
from game.constants import DEBUG_TRAVEL_SECS_PER_HOP, TRAVEL_SECS_PER_UNIT
from game.economy import (
    ball_capacity,
    ball_production_rate,
    battery_capacity,
    effective_attack_value,
    effective_cloaking,
    effective_defense_value,
    effective_sensors,
    effective_terraform,
    energy_consumption,
    engine_speed,
    generator_production,
    is_powered,
    next_ship_upgrade_cost,
    ship_generator_production,
    ship_is_moving,
    ship_powered,
    ship_repair_cost,
)
from game.graph import dijkstra_path, edge_weight
from game.planets import init_planet_timestamps
from game.ticks import apply_decay, apply_ship_energy
from models import Planet, Ship, SpaceNode
from repositories.notifications import add_notification
from repositories.players import player_by_id
from api.services.after_commit import publish_after_commit
from api.services.concurrency import lock_ship
from api.notification_messages import (
    deposit_full_notice,
    planet_decay_notice,
    ship_arrived_at_planet,
    ship_entered_orbit,
    ship_stranded,
)
from api.services.mining_service import apply_planet_mining
from api.services.onboarding_service import mark_onboarding_voyage_if_arrived

logger = logging.getLogger(__name__)
_NO_TICK_LOCK = object()
_TICK_ADVISORY_LOCK_KEY = 42004200
_RESET_TIMESTAMPS_ADVISORY_LOCK_KEY = 42004201


def _planet_payload(planet) -> dict:
    return {
        "id": planet.id,
        "node_id": planet.node_id,
        "owner_id": planet.owner_id,
        "atmosphere": planet.atmosphere,
        "temperature": planet.temperature,
        "level": planet.level,
        "stability": planet.stability,
        "ball_capacity": ball_capacity(planet.stability),
        "production_rate": ball_production_rate(planet.stability),
        "grass": planet.grass,
        "plants": planet.plants,
        "trees": planet.trees,
        "herbivores": planet.herbivores,
        "carnivores": planet.carnivores,
        "grass_names": list(planet.grass_names or []),
        "plant_names": list(planet.plant_names or []),
        "tree_names": list(planet.tree_names or []),
        "herbivore_names": list(planet.herbivore_names or []),
        "carnivore_names": list(planet.carnivore_names or []),
    }


def _ship_payload(db, ship) -> dict:
    equipped = [m for m in (
        ship.generator, ship.battery, ship.engine, ship.terraform,
        ship.weapon, ship.shields, ship.sensors, ship.cloaking,
    ) if m is not None]
    powered = is_powered(
        ship.energy, ship.generator, equipped,
        ship.sensors, ship.cloaking, ship.terraform, ship.engine,
        moving=ship_is_moving(ship),
    )
    return {
        "id": ship.id,
        "name": ship.name,
        "level": ship.level,
        "upgrade_cost": next_ship_upgrade_cost(ship.level),
        "hold": ship.hold,
        "hp": ship.hp,
        "hull": ship.hull,
        "repair_cost": ship_repair_cost(ship.hull, ship.hp),
        "battery_capacity": battery_capacity(ship.battery),
        "generator_production": generator_production(ship.generator, equipped),
        "energy_consumption_idle": energy_consumption(ship.sensors, ship.cloaking, ship.terraform, ship.engine, moving=False),
        "energy_consumption_moving": energy_consumption(ship.sensors, ship.cloaking, ship.terraform, ship.engine, moving=True),
        "powered": powered,
        "effective_attack": effective_attack_value(ship.weapon, equipped, powered=powered),
        "effective_defense": effective_defense_value(ship.shields, equipped, powered=powered),
        "engine_speed": engine_speed(db, ship),
        "effective_sensors": effective_sensors(db, ship),
        "effective_cloaking": effective_cloaking(db, ship),
        "effective_terraform": effective_terraform(db, ship),
        "energy": ship.energy,
        "current_node_id": ship.current_node_id,
        "initial_departure_epoch_seconds": ship.initial_departure_epoch_seconds,
        "departure_epoch_seconds": ship.departure_epoch_seconds,
        "arrival_epoch_seconds": ship.arrival_epoch_seconds,
        "final_arrival_epoch_seconds": ship.final_arrival_epoch_seconds,
        "paused_epoch_seconds": ship.paused_epoch_seconds,
        "next_hop_node_id": ship.next_hop_node_id,
        "destination_node_id": ship.destination_node_id,
    }


def _apply_travel_power(db, ship: Ship, now: int) -> bool:
    """A ship can move only with a working, powered engine: pause a traveling ship
    that loses power or loses its engine mid-arc, and resume it once both are back.
    Returns True while the ship is paused (frozen on the current arc) so arrival
    processing is skipped."""
    can_move = ship_powered(db, ship) and engine_speed(db, ship) > 0
    if ship.paused_epoch_seconds:
        if not can_move:
            return True
        # Resume: shift the schedule forward by the paused duration, preserving the
        # remaining time on the current arc and the overall ETA.
        pause = now - ship.paused_epoch_seconds
        if pause > 0:
            ship.departure_epoch_seconds += pause
            ship.arrival_epoch_seconds += pause
            if ship.final_arrival_epoch_seconds:
                ship.final_arrival_epoch_seconds += pause
            if ship.initial_departure_epoch_seconds:
                ship.initial_departure_epoch_seconds += pause
        ship.paused_epoch_seconds = 0
        return False
    if not can_move:
        ship.paused_epoch_seconds = now
        return True
    return False


def finalize_ship_arrival(db, ship: Ship, now: int | None = None) -> bool:
    """Advance a ship through all overdue hops in one pass and run arrival side effects."""
    ship = lock_ship(db, ship)
    if ship is None:
        return False
    if ship.arrival_epoch_seconds == 0:
        return False
    now = int(time.time()) if now is None else now
    if _apply_travel_power(db, ship, now):
        return False
    if now < ship.arrival_epoch_seconds:
        return False

    owner = player_by_id(db, ship.owner_id)

    # Catch up every overdue hop using the actual arrival time as the next departure,
    # so departure_epoch_seconds is accurate and the frontend animation fraction is correct.
    while ship.arrival_epoch_seconds != 0 and now >= ship.arrival_epoch_seconds:
        prev_arrival = ship.arrival_epoch_seconds
        ship.current_node_id = ship.next_hop_node_id

        if ship.current_node_id == ship.destination_node_id:
            ship.arrival_epoch_seconds = 0
            ship.final_arrival_epoch_seconds = 0
            ship.initial_departure_epoch_seconds = 0
            ship.next_hop_node_id = None
            dest_node = db.get(SpaceNode, ship.destination_node_id)
            if owner and dest_node:
                dest_label = dest_node.name if dest_node.name else f"node #{dest_node.id}"
                add_notification(db, owner.id, ship_arrived_at_planet(ship.name, dest_label))
            break
        else:
            path = dijkstra_path(db, ship.current_node_id, ship.destination_node_id) if ship.destination_node_id else None
            if path and len(path) > 1:
                ship.next_hop_node_id = path[1]
                w = edge_weight(db, ship.current_node_id, path[1]) or 1
                if owner and getattr(owner, "debug_mode", False):
                    hop_eta = DEBUG_TRAVEL_SECS_PER_HOP
                else:
                    # engine_speed is guaranteed > 0 here: _apply_travel_power pauses
                    # any ship without a working engine before reaching this point.
                    speed = engine_speed(db, ship)
                    hop_eta = max(1, w * TRAVEL_SECS_PER_UNIT // speed)
                ship.departure_epoch_seconds = prev_arrival
                ship.arrival_epoch_seconds = prev_arrival + hop_eta
            else:
                ship.arrival_epoch_seconds = 0
                ship.next_hop_node_id = None
                ship.destination_node_id = ship.current_node_id
                break

    arriving_cloaking = effective_cloaking(db, ship)
    mark_onboarding_voyage_if_arrived(db, ship)
    ship_payload = _ship_payload(db, ship)
    for watcher in db.query(Ship).all():
        if (
            watcher.id != ship.id
            and watcher.current_node_id == ship.current_node_id
            and watcher.arrival_epoch_seconds == 0
            and arriving_cloaking <= effective_sensors(db, watcher)
        ):
            watcher_owner = player_by_id(db, watcher.owner_id)
            if watcher_owner:
                add_notification(db, watcher_owner.id, ship_entered_orbit(ship.name))
                try:
                    publish_after_commit(db, watcher_owner.id, "ship", ship_payload)
                except Exception:
                    pass
    return True


def update_ship_travel(db, ship: Ship, now: int | None = None) -> bool:
    """Advance movement and complete arrival for one ship."""
    ship = lock_ship(db, ship)
    if ship is None:
        return False
    now = int(time.time()) if now is None else now
    apply_ship_energy(db, ship, now)
    return finalize_ship_arrival(db, ship, now)


def _tick_mining(now: int):
    # One short transaction per planet (like _tick_planets): mining writes the planet's
    # `items` ball-stack rows, and the request path applies mining on read too
    # (GET /planets/{id}/inventory). A single transaction over all planets held those
    # item-row locks for the whole loop and deadlocked against those requests; per-planet
    # transactions release each lock immediately, so at worst a request briefly waits.
    with get_db() as db:
        planet_ids = [pid for (pid,) in db.query(Planet.id).order_by(Planet.id).all()]

    for planet_id in planet_ids:
        try:
            with get_db() as db:
                planet_query = db.query(Planet).filter(Planet.id == planet_id)
                if db.bind.dialect.name == "postgresql":
                    planet_query = planet_query.with_for_update(skip_locked=True)
                planet = planet_query.first()
                if planet is None:
                    continue
                node_name = planet.node.name
                result = apply_planet_mining(db, planet, now)
                if result.gained <= 0:
                    continue
                if result.became_full:
                    add_notification(db, planet.owner_id, deposit_full_notice(node_name))
                try:
                    publish_after_commit(db, planet.owner_id, "planet", {"id": planet.id, "balls": result.new_balls})
                except Exception:
                    pass
        except Exception:
            logger.exception("Error tick planet mine id=%s", planet_id)


def _tick_planets(now: int):
    with get_db() as db:
        planet_ids = [pid for (pid,) in db.query(Planet.id).order_by(Planet.id).all()]

    for planet_id in planet_ids:
        try:
            with get_db() as db:
                planet_query = db.query(Planet).filter(Planet.id == planet_id)
                if db.bind.dialect.name == "postgresql":
                    planet_query = planet_query.with_for_update(skip_locked=True)
                planet = planet_query.first()
                if planet is None:
                    continue
                change = apply_decay(planet, now)
                if change is not None:
                    if planet.owner_id is not None:
                        add_notification(db, planet.owner_id, planet_decay_notice(planet.node.name, change))
                    try:
                        payload = _planet_payload(planet)
                        notified = set()
                        if planet.owner_id is not None:
                            publish_after_commit(db, planet.owner_id, "planet", payload)
                            notified.add(planet.owner_id)
                        for ship in db.query(Ship).filter(
                            Ship.current_node_id == planet.node_id,
                            Ship.arrival_epoch_seconds == 0,
                        ).all():
                            if ship.owner_id and ship.owner_id not in notified:
                                publish_after_commit(db, ship.owner_id, "planet", payload)
                                notified.add(ship.owner_id)
                    except Exception:
                        pass
        except Exception:
            logger.exception("Error tick planet id=%s", planet_id)


def _tick_ships(now: int):
    # Per-ship transactions: ship reads apply energy/arrival on read too
    # (ship_service._refresh_ship -> update_ship_travel), so a single transaction over all
    # ships would hold their `ships` row locks for the whole loop and deadlock against
    # those requests. Short per-ship transactions release each lock immediately.
    with get_db() as db:
        ship_ids = [sid for (sid,) in db.query(Ship.id).all()]

    for ship_id in ship_ids:
        try:
            with get_db() as db:
                ship_query = db.query(Ship).filter(Ship.id == ship_id)
                if db.bind.dialect.name == "postgresql":
                    ship_query = ship_query.with_for_update(skip_locked=True)
                ship = ship_query.first()
                if ship is None:
                    continue
                old_energy = ship.energy or 0
                apply_ship_energy(db, ship, now)
                if (ship.energy or 0) != old_energy and ship.owner_id:
                    try:
                        publish_after_commit(db, ship.owner_id, "ship", _ship_payload(db, ship))
                    except Exception:
                        pass
        except Exception:
            logger.exception("Error tick ship id=%s", ship_id)


def _tick_arrivals(now: int):
    # Per-ship transactions, same reasoning as _tick_ships: finalize_ship_arrival writes
    # the `ships` row and the request path runs it on read, so a loop-wide transaction
    # deadlocks against ship reads. (The old single transaction also aborted the whole
    # loop on any one ship's error.)
    with get_db() as db:
        ship_ids = [sid for (sid,) in db.query(Ship.id).all()]

    for ship_id in ship_ids:
        try:
            with get_db() as db:
                ship_query = db.query(Ship).filter(Ship.id == ship_id)
                if db.bind.dialect.name == "postgresql":
                    ship_query = ship_query.with_for_update(skip_locked=True)
                ship = ship_query.first()
                if ship is None:
                    continue
                was_paused = bool(ship.paused_epoch_seconds)
                arrived = finalize_ship_arrival(db, ship, now)
                now_paused = bool(ship.paused_epoch_seconds)
                # Only notify when the strand is permanent (no generator output can ever
                # repower the ship); underpowered ships limp in short pause/resume cycles
                # and would otherwise spam a notification every tick.
                if (now_paused and not was_paused and ship.owner_id
                        and ship_generator_production(db, ship) == 0):
                    add_notification(db, ship.owner_id, ship_stranded(ship.name))
                if (arrived or was_paused != now_paused) and ship.owner_id:
                    try:
                        publish_after_commit(db, ship.owner_id, "ship", _ship_payload(db, ship))
                    except Exception:
                        pass
        except Exception:
            logger.exception("Error tick ship arrival id=%s", ship_id)


def _acquire_tick_lock():
    engine = get_engine()
    if engine.dialect.name != "postgresql":
        return _NO_TICK_LOCK
    connection = engine.connect()
    try:
        locked = connection.execute(
            text("SELECT pg_try_advisory_lock(:key)"),
            {"key": _TICK_ADVISORY_LOCK_KEY},
        ).scalar()
        if not locked:
            connection.close()
            return None
        return connection
    except Exception:
        connection.close()
        raise


def _release_tick_lock(lock):
    if lock is None or lock is _NO_TICK_LOCK:
        return
    try:
        lock.execute(
            text("SELECT pg_advisory_unlock(:key)"),
            {"key": _TICK_ADVISORY_LOCK_KEY},
        )
    finally:
        lock.close()


def run_tick():
    """Apply one full background tick. Safe to call repeatedly."""
    tick_lock = _acquire_tick_lock()
    if tick_lock is None:
        logger.debug("Skipping background tick; another scheduler holds the tick lock")
        return
    now = int(time.time())
    started = time.perf_counter()
    try:
        try:
            _tick_mining(now)
        except Exception:
            logger.exception("Error ticking mining")
        try:
            _tick_planets(now)
        except Exception:
            logger.exception("Error ticking planets")
        try:
            _tick_ships(now)
        except Exception:
            logger.exception("Error ticking ships")
        try:
            _tick_arrivals(now)
        except Exception:
            logger.exception("Error ticking ship arrivals")
    finally:
        _release_tick_lock(tick_lock)
        logger.info("Tick completed in %.2fs", time.perf_counter() - started)


def reset_timestamps():
    """Initialize planet/ship tick counters so a restart does not produce a
    large accrual backlog on the first tick."""
    now = int(time.time())
    with get_db() as db:
        if db.bind.dialect.name == "postgresql":
            locked = db.execute(
                text("SELECT pg_try_advisory_xact_lock(:key)"),
                {"key": _RESET_TIMESTAMPS_ADVISORY_LOCK_KEY},
            ).scalar()
            if not locked:
                logger.info("Skipping timestamp reset; another startup holds the reset lock")
                return
        for planet in db.query(Planet).all():
            init_planet_timestamps(planet, now)
        for ship in db.query(Ship).all():
            ship.last_energy_check = now
