"""On-demand planet mining accrual."""
import time
from dataclasses import dataclass

from api.services.concurrency import lock_planet
from game.economy import ball_capacity, ball_production_rate, production_efficiency
from models import Planet
from repositories.inventory import planet_balls, planet_total_units, store_balls_to_planet


def owned_planet_count(db, owner_id) -> int:
    """Planets a player owns right now (drives the claim cost and the production efficiency)."""
    return db.query(Planet).filter(Planet.owner_id == owner_id).count()


@dataclass
class PlanetMiningResult:
    old_balls: int
    new_balls: int
    gained: int
    became_full: bool


def apply_planet_mining(db, planet, now: int | None = None) -> PlanetMiningResult:
    """Materialize time-based native ball production for one planet."""
    planet = lock_planet(db, planet)
    if planet is None:
        return PlanetMiningResult(0, 0, 0, False)
    now = int(time.time()) if now is None else now
    current_balls = planet_balls(db, planet)

    if planet.owner_id is None:
        planet.last_mine_check = now
        return PlanetMiningResult(current_balls, current_balls, 0, False)

    rate = ball_production_rate(planet.level) * production_efficiency(owned_planet_count(db, planet.owner_id))
    if rate <= 0:
        planet.last_mine_check = now
        return PlanetMiningResult(current_balls, current_balls, 0, False)

    if not planet.last_mine_check:
        planet.last_mine_check = now
        return PlanetMiningResult(current_balls, current_balls, 0, False)

    gained = int((now - planet.last_mine_check) * rate)
    if gained <= 0:
        return PlanetMiningResult(current_balls, current_balls, 0, False)

    # Capacity counts the WHOLE deposit (balls + modules + items), so production stops when the total
    # deposit is full — not just the native-ball stack.
    cap = ball_capacity(planet.level)
    current_units = planet_total_units(db, planet)
    storable = max(0, cap - current_units)
    if storable == 0:
        planet.last_mine_check = now
        return PlanetMiningResult(current_balls, current_balls, 0, False)

    gained = min(gained, storable)
    was_full = current_units >= cap
    stored = store_balls_to_planet(db, planet, gained, cap)
    new_balls = planet_balls(db, planet)
    planet.last_mine_check += int(gained / rate)
    return PlanetMiningResult(
        old_balls=current_balls,
        new_balls=new_balls,
        gained=stored,
        became_full=(not was_full and current_units + stored >= cap),
    )
