"""Background tick: ball production, planet decay, ship movement/regeneration/energy,
and arrival detection.

Scheduled by api/scheduler.py. State changes are persisted as notification rows.
"""
import logging
import time

from sqlalchemy import func, text

from database import get_db, get_engine
from game.constants import DEBUG_TRAVEL_SECS_PER_HOP
from game.npc_players import NPC_PLAYERS
from game.economy import (
    OVERVOLTABLE_SLOTS,
    ball_capacity,
    ball_production_rate,
    battery_capacity,
    effective_attack,
    effective_cloaking,
    effective_defense,
    effective_sensors,
    effective_terraform,
    engine_speed,
    hop_travel_seconds,
    generator_production,
    next_ship_upgrade_cost,
    ship_energy_consumption,
    ship_generator_production,
    ship_powered,
    ship_repair_cost,
)
from game.galaxy_generation import ensure_free_planet_buffer, respawn_npc_defenders
from game.graph import dijkstra_path, edge_weight
from game.planets import init_planet_timestamps
from game.ticks import apply_decay, apply_ship_energy
from models import Item, NPCPlayerState, Planet, Ship, SpaceNode
from repositories.notifications import add_notification
from repositories.players import player_by_id
from api.services.after_commit import broadcast_after_commit, publish_after_commit
from api.services.concurrency import lock_ship
from api.services.npc_offensive_service import resolve_npc_arrival, run_npc_offensive
from api.services.travel_events_service import maybe_roll_travel_event
from api.notification_messages import (
    deposit_full_notice,
    planet_decay_notice,
    ship_arrived_at_planet,
    ship_entered_orbit,
    ship_stranded,
)
from api.services.mining_service import apply_planet_mining

logger = logging.getLogger(__name__)
_NO_TICK_LOCK = object()
_TICK_ADVISORY_LOCK_KEY = 42004200
_RESET_TIMESTAMPS_ADVISORY_LOCK_KEY = 42004201


def _planet_payload(planet) -> dict:
    return {
        "id": planet.id,
        "node_id": planet.node_id,
        "owner_id": planet.owner_id,
        "is_sanctuary": planet.is_sanctuary,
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
    powered = ship_powered(db, ship)
    return {
        "id": ship.id,
        "name": ship.name,
        "level": ship.level,
        "upgrade_cost": next_ship_upgrade_cost(ship.level),
        "hold": ship.hold,
        # Total units in the hold, summed exactly like the /ships/{id}/inventory endpoint
        # (all Item rows on this ship). Lets the ship-view SSE handler skip the inventory
        # refetch on energy/arrival ticks (which never touch the hold) and refresh only when
        # the hold actually changed (e.g. combat loot).
        "hold_used": int(db.query(func.sum(Item.quantity)).filter(Item.ship_id == ship.id).scalar() or 0),
        "hp": ship.hp,
        "hull": ship.hull,
        "repair_cost": ship_repair_cost(ship.hull, ship.hp),
        "battery_capacity": battery_capacity(ship.battery),
        "generator_production": generator_production(ship.generator, equipped),
        "energy_consumption_idle": ship_energy_consumption(db, ship, moving=False),
        "energy_consumption_moving": ship_energy_consumption(db, ship, moving=True),
        "powered": powered,
        **{f"overvolt_{slot}": bool(getattr(ship, f"overvolt_{slot}", False)) for slot in OVERVOLTABLE_SLOTS},
        "effective_attack": effective_attack(db, ship),
        "effective_defense": effective_defense(db, ship),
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
        "jump_target_node_id": ship.jump_target_node_id,
        "jump_ready_epoch_seconds": ship.jump_ready_epoch_seconds or 0,
        "jump_cooldown_until": ship.jump_cooldown_until or 0,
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
    arrived_at_destination = False
    hops_done = 0

    # Catch up every overdue hop using the actual arrival time as the next departure,
    # so departure_epoch_seconds is accurate and the frontend animation fraction is correct.
    while ship.arrival_epoch_seconds != 0 and now >= ship.arrival_epoch_seconds:
        prev_arrival = ship.arrival_epoch_seconds
        ship.current_node_id = ship.next_hop_node_id
        hops_done += 1

        if ship.current_node_id == ship.destination_node_id:
            ship.arrival_epoch_seconds = 0
            ship.final_arrival_epoch_seconds = 0
            ship.initial_departure_epoch_seconds = 0
            ship.next_hop_node_id = None
            arrived_at_destination = True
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
                    onward_eta = DEBUG_TRAVEL_SECS_PER_HOP * (len(path) - 2)
                else:
                    # engine_speed is guaranteed > 0 here: _apply_travel_power pauses
                    # any ship without a working engine before reaching this point.
                    speed = engine_speed(db, ship)
                    hop_eta = hop_travel_seconds(w, speed)
                    onward_eta = sum(
                        hop_travel_seconds(edge_weight(db, path[i], path[i + 1]) or 1, speed)
                        for i in range(1, len(path) - 1)
                    )
                ship.departure_epoch_seconds = prev_arrival
                ship.arrival_epoch_seconds = prev_arrival + hop_eta
                # Keep the whole-trip ETA in sync with the live per-hop schedule: the
                # estimate made at departure drifts if engine speed or the route changed
                # mid-trip, leaving final_arrival in the past while the ship is still
                # traveling (the client would show "Arrived" before the real arrival).
                ship.final_arrival_epoch_seconds = ship.arrival_epoch_seconds + onward_eta
            else:
                ship.arrival_epoch_seconds = 0
                ship.next_hop_node_id = None
                ship.destination_node_id = ship.current_node_id
                break

    # Random in-travel event: at most once per ship per pass, only if it completed a hop and is still
    # under way (a breakdown can extend arrival; hp/energy/cargo effects don't disturb the loop above).
    if hops_done and not arrived_at_destination and ship.arrival_epoch_seconds != 0:
        maybe_roll_travel_event(db, ship, owner, now)

    # An NPC raider that has just reached its target resolves the garrison fight here, once: it
    # conquers the world (and stays as its garrison) or, on a loss, is destroyed. No-op for any
    # non-NPC ship (resolve_npc_arrival self-gates on the NPC owner).
    if arrived_at_destination:
        outcome = resolve_npc_arrival(db, ship, now)
        if outcome.changed or outcome.ship_destroyed:
            broadcast_after_commit(db, "galaxy_updated", {})
        if outcome.ship_destroyed:
            # The raider was destroyed; nothing left to announce arrival for (and `ship` is now gone).
            return True

    arriving_cloaking = effective_cloaking(db, ship)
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
    """Advance movement, complete arrival, and complete a charged waypoint jump for one ship. This is the
    read-refresh chokepoint (lock_for_action) too, so a jump finishes on read as well as on the tick."""
    ship = lock_ship(db, ship)
    if ship is None:
        return False
    now = int(time.time()) if now is None else now
    apply_ship_energy(db, ship, now)
    arrived = finalize_ship_arrival(db, ship, now)
    from api.services.jump_service import finalize_jump
    jumped = finalize_jump(db, ship, now)
    return arrived or jumped


_TICK_BATCH_SIZE = 200


def _lock_chunk(db, model, ids):
    """Lock the given ids FOR UPDATE in one statement. On PostgreSQL skip_locked leaves
    rows currently held by a request for the next tick rather than waiting on them, so the
    tick never blocks (and so can never be a party in a lock-wait cycle / deadlock)."""
    query = db.query(model).filter(model.id.in_(ids))
    if db.bind.dialect.name == "postgresql":
        query = query.with_for_update(skip_locked=True)
    return query.all()


def _run_batched(model, ids, process_row, label):
    """Run process_row(db, obj) for every id, batching up to _TICK_BATCH_SIZE rows per
    transaction to amortise BEGIN/COMMIT and the row-locking SELECT. Batches stay small so
    row locks are still held only briefly (a request waits at most one batch, and skip_locked
    means the tick itself never waits). If a batch errors it is rolled back and its rows are
    retried one transaction each, so a single bad row cannot starve the rest of its batch;
    the per-row work is timestamp-based and idempotent, so re-running a rolled-back batch's
    rows reproduces the same result."""
    for start in range(0, len(ids), _TICK_BATCH_SIZE):
        chunk = ids[start:start + _TICK_BATCH_SIZE]
        try:
            with get_db() as db:
                for obj in _lock_chunk(db, model, chunk):
                    process_row(db, obj)
        except Exception:
            logger.exception("Tick %s batch failed; retrying rows individually", label)
            for one in chunk:
                try:
                    with get_db() as db:
                        for obj in _lock_chunk(db, model, [one]):
                            process_row(db, obj)
                except Exception:
                    logger.exception("Error tick %s id=%s", label, one)


def _tick_mining(now: int):
    # Mining writes the planet's `items` ball-stack rows, and the request path applies mining
    # on read too (GET /planets/{id}/inventory). Batched transactions (not one over all
    # planets) keep the held item-row locks short, and skip_locked means the tick never waits
    # on a request-held row, so the deadlock the loop-wide transaction caused cannot recur.
    with get_db() as db:
        planet_ids = [pid for (pid,) in db.query(Planet.id).order_by(Planet.id).all()]

    def process(db, planet):
        node_name = planet.node.name
        result = apply_planet_mining(db, planet, now)
        if result.gained <= 0:
            return
        if result.became_full:
            add_notification(db, planet.owner_id, deposit_full_notice(node_name))
        try:
            publish_after_commit(db, planet.owner_id, "planet", {"id": planet.id, "balls": result.new_balls})
        except Exception:
            pass

    _run_batched(Planet, planet_ids, process, "planet mine")


def _tick_jumps(now: int):
    # Complete charged waypoint jumps. Only ships with a pending jump (jump_ready_epoch_seconds != 0)
    # do any work; the request path also finalizes jumps on read (update_ship_travel).
    with get_db() as db:
        ship_ids = [
            sid for (sid,) in db.query(Ship.id)
            .filter(Ship.jump_ready_epoch_seconds != 0)
            .all()
        ]

    def process(db, ship):
        from api.services.jump_service import finalize_jump
        if finalize_jump(db, ship, now) and ship.owner_id:
            try:
                publish_after_commit(db, ship.owner_id, "ship", _ship_payload(db, ship))
            except Exception:
                pass

    _run_batched(Ship, ship_ids, process, "ship jump")


def _tick_planets(now: int):
    with get_db() as db:
        planet_ids = [pid for (pid,) in db.query(Planet.id).order_by(Planet.id).all()]

    def process(db, planet):
        change = apply_decay(planet, now)
        if change is None:
            return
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

    _run_batched(Planet, planet_ids, process, "planet")


def _tick_ships(now: int):
    # Batched transactions: ship reads apply energy/arrival on read too
    # (ship_service._refresh_ship -> update_ship_travel). Small batches keep the `ships` row
    # locks short and skip_locked means the tick never waits on a request-held row, so the
    # loop-wide deadlock against those reads cannot recur.
    with get_db() as db:
        ship_ids = [sid for (sid,) in db.query(Ship.id).all()]

    def process(db, ship):
        old_energy = ship.energy or 0
        apply_ship_energy(db, ship, now)
        if (ship.energy or 0) != old_energy and ship.owner_id:
            try:
                publish_after_commit(db, ship.owner_id, "ship", _ship_payload(db, ship))
            except Exception:
                pass

    _run_batched(Ship, ship_ids, process, "ship")


def _tick_arrivals(now: int):
    # Batched transactions, same reasoning as _tick_ships: finalize_ship_arrival writes the
    # `ships` row and the request path runs it on read. Only ships that are actually traveling
    # (arrival_epoch_seconds != 0, which includes paused-mid-arc ships) can do any work here;
    # a stationary ship returns immediately, so we skip them and avoid locking them at all.
    with get_db() as db:
        ship_ids = [
            sid for (sid,) in db.query(Ship.id)
            .filter(Ship.arrival_epoch_seconds != 0)
            .all()
        ]

    def process(db, ship):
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

    _run_batched(Ship, ship_ids, process, "ship arrival")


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


def _tick_npc_respawn(now: int):
    """Re-seed every NPC's defenders whose respawn cooldown has elapsed since they were destroyed,
    and nudge connected clients to refresh the galaxy map when any reappear."""
    with get_db() as db:
        if respawn_npc_defenders(db, now):
            broadcast_after_commit(db, "galaxy_updated", {})


def _tick_npc_offensive(now: int):
    """Each NPC raids worlds (api/services/npc_offensive_service): immediately the first time its
    schedule is unset, then once every npc_player.offensive_interval_seconds. The per-NPC timer lives
    in npc_player_state, so each cadence persists across restarts — a restart mid-interval does not
    re-trigger a raid (only the very first run, when the timer is still NULL, is immediate)."""
    with get_db() as db:
        refreshed = False
        for npc_player in NPC_PLAYERS:
            state = db.get(NPCPlayerState, npc_player.key)
            if state is None:
                state = NPCPlayerState(npc_player_key=npc_player.key)
                db.add(state)
            last = state.last_offensive_at
            if last is not None and now - last < npc_player.offensive_interval_seconds:
                continue
            # First run (timer unset) fires immediately; thereafter once per interval. The stamp and
            # the raid share this get_db transaction, so they commit together — a failure rolls back
            # both and the next tick retries cleanly.
            state.last_offensive_at = now
            if run_npc_offensive(db, npc_player, now):
                refreshed = True
        if refreshed:
            broadcast_after_commit(db, "galaxy_updated", {})


def _tick_replenish_planets():
    """Top up the pool of unclaimed neutral planets so it never runs dry as players claim
    planets during normal play. claim_planet consumes from the pool without refilling it, and
    only startup and registration mint planets otherwise; this keeps a buffer ready between
    registrations. Idempotent and threshold-based, so it generates nothing when the pool is
    already full. Nudges connected clients to refresh the galaxy map when it mints planets."""
    with get_db() as db:
        if ensure_free_planet_buffer(db):
            broadcast_after_commit(db, "galaxy_updated", {})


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
        try:
            _tick_jumps(now)
        except Exception:
            logger.exception("Error ticking ship jumps")
        try:
            _tick_replenish_planets()
        except Exception:
            logger.exception("Error replenishing neutral planets")
        try:
            _tick_npc_respawn(now)
        except Exception:
            logger.exception("Error respawning NPC defenders")
        try:
            _tick_npc_offensive(now)
        except Exception:
            logger.exception("Error running NPC offensive")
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
