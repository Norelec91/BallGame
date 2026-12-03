from models import Ship

from .economy import (
    engine_speed,
    hop_travel_seconds,
    ship_battery_capacity,
    ship_energy_consumption,
    ship_generator_production,
    ship_is_moving,
)
from .graph import edge_weight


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
    production = ship_generator_production(db, ship)
    consumption = ship_energy_consumption(db, ship, moving=moving)
    cap = ship_battery_capacity(db, ship)
    # Parallel bus: the generator powers the modules directly; only the surplus or
    # deficit flows in/out of the battery. If it can't sustain them, modules drop.
    powered_at_start = (ship.energy or 0) > 0 or production >= consumption
    drain = consumption if powered_at_start else 0
    ship.energy = max(0, min(cap, (ship.energy or 0) + (production - drain) * elapsed))
    ship.last_energy_check = now


