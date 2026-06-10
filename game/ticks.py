from collections import namedtuple

from models import Planet, Ship

from .biology import clamp_bio_to_level
from .economy import (
    engine_speed,
    hop_travel_seconds,
    shed_overvolts,
    ship_battery_capacity,
    ship_energy_consumption,
    ship_generator_production,
    ship_is_moving,
)
from .graph import dijkstra_path, edge_weight
from .planets import calculate_level


def reschedule_current_hop(db, ship: Ship, now: int) -> None:
    """Re-time the hop the ship is currently traversing to its live engine speed, preserving the
    elapsed-distance fraction so the ship keeps the same on-screen position. Call this whenever
    engine speed changes mid-arc — an engine overvolt toggled on/off, or a brownout shedding it —
    so the leg already underway speeds up or slows down immediately instead of only from the next
    node. No-op when the ship is not mid-hop, is paused, the hop is already overdue, or it has no
    working engine (the pause/arrival logic owns those cases)."""
    arr = ship.arrival_epoch_seconds or 0
    dep = ship.departure_epoch_seconds or 0
    if arr == 0 or ship.paused_epoch_seconds or ship.next_hop_node_id is None:
        return
    if now >= arr or arr <= dep:
        return
    speed = engine_speed(db, ship)
    if speed <= 0:
        return
    frac = (now - dep) / (arr - dep)
    frac = 0.0 if frac < 0 else 1.0 if frac > 1 else frac
    weight = edge_weight(db, ship.current_node_id, ship.next_hop_node_id) or 1
    total_new = hop_travel_seconds(weight, speed)
    # Re-anchor departure into the (synthetic) past so the fraction at `now` is unchanged: the ship
    # stays put and only its remaining time changes.
    ship.departure_epoch_seconds = now - round(total_new * frac)
    ship.arrival_epoch_seconds = now + round(total_new * (1 - frac))
    # Rebuild the whole-trip ETA from the new current-hop arrival at the live speed.
    onward = 0
    if ship.destination_node_id and ship.next_hop_node_id != ship.destination_node_id:
        path = dijkstra_path(db, ship.next_hop_node_id, ship.destination_node_id)
        if path and len(path) > 1:
            onward = sum(
                hop_travel_seconds(edge_weight(db, path[i], path[i + 1]) or 1, speed)
                for i in range(len(path) - 1)
            )
    ship.final_arrival_epoch_seconds = ship.arrival_epoch_seconds + onward


def start_travel(db, ship: Ship, path: list, now: int) -> None:
    """Send a ship traveling along a precomputed node path (path[0] is its current node).

    Sets the per-hop schedule the same way a player move does: depart now, arrive at the first hop
    after its travel time, with the whole-trip ETA summed over the route at the ship's live engine
    speed. Unlike the player move_ship this performs no owner-visibility checks, so it can route an
    NPC toward a hostile world the empire cannot 'see'. No-op for a path of fewer than two nodes."""
    if not path or len(path) < 2:
        return
    speed = max(1, engine_speed(db, ship))
    next_hop_id = path[1]
    hop_eta = hop_travel_seconds(edge_weight(db, path[0], next_hop_id) or 1, speed)
    total_eta = sum(
        hop_travel_seconds(edge_weight(db, path[i], path[i + 1]) or 1, speed)
        for i in range(len(path) - 1)
    )
    ship.destination_node_id = path[-1]
    ship.next_hop_node_id = next_hop_id
    ship.departure_epoch_seconds = now
    ship.arrival_epoch_seconds = now + hop_eta
    ship.final_arrival_epoch_seconds = now + total_eta
    ship.initial_departure_epoch_seconds = now


def apply_ship_energy(db, ship: Ship, now: int):
    """Like apply_planet_energy, but for the ship: the engine consumes only while moving."""
    if ship.last_energy_check == 0:
        ship.last_energy_check = now
        return
    elapsed = now - ship.last_energy_check
    if elapsed <= 0:
        return
    moving = ship_is_moving(ship)
    engine_was_overvolted = bool(getattr(ship, "overvolt_engine", False))
    production = ship_generator_production(db, ship)
    consumption = ship_energy_consumption(db, ship, moving=moving)
    # Brownout (battery already empty): if the load — overvolt strain included — outruns the
    # generator, shed the overvolt toggles instead of going fully dark, then recompute on the
    # sustainable base load. Overvolt is the only way to push consumption past production here.
    if (ship.energy or 0) <= 0 and consumption > production and shed_overvolts(ship):
        consumption = ship_energy_consumption(db, ship, moving=moving)
    cap = ship_battery_capacity(db, ship)
    # Parallel bus: the generator powers the modules directly; only the surplus or
    # deficit flows in/out of the battery. If it can't sustain them, modules drop.
    powered_at_start = (ship.energy or 0) > 0 or production >= consumption
    drain = consumption if powered_at_start else 0
    ship.energy = max(0, min(cap, (ship.energy or 0) + (production - drain) * elapsed))
    ship.last_energy_check = now
    # Brownout (battery just drained by an overvolt deficit): shed now so the next step runs on
    # the sustainable base load instead of oscillating between lit and dark.
    if ship.energy == 0 and consumption > production:
        shed_overvolts(ship)
    # If the brownout just dropped the engine overvolt mid-arc, re-time the current hop at the
    # now-lower speed so the ship slows down immediately instead of coasting to the boosted arrival.
    if engine_was_overvolted and not getattr(ship, "overvolt_engine", False) and moving:
        reschedule_current_hop(db, ship, now)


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
