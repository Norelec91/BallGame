"""Attack stamina: a ship holds up to ATTACK_CHARGES_MAX attack charges, and every conquest attempt
spends one (and attack_energy_cost of the battery); one charge comes back every ATTACK_CHARGE_SECS.
Attacks between ships are free.

Stored as a single timestamp per ship, `ships.attack_recharged_at`: the moment its charges are full
again (0 or past = full). Each charge spent pushes it ATTACK_CHARGE_SECS further, so the count is
derived from how far ahead of now it lies — no tick work, and a restart loses nothing.
"""
from .constants import ATTACK_CHARGE_SECS, ATTACK_CHARGES_MAX, ATTACK_ENERGY_BATTERY_FRACTION


def attack_energy_cost(battery_capacity: int) -> int:
    """Energy one attack drains: a fixed share of the battery, so it fits every ship's battery."""
    return int(max(0, battery_capacity or 0) * ATTACK_ENERGY_BATTERY_FRACTION)


def attack_charges(recharged_at: int, now: int) -> int:
    """Charges available now."""
    pending = max(0, (recharged_at or 0) - now)
    missing = -(-pending // ATTACK_CHARGE_SECS)   # ceil
    return max(0, ATTACK_CHARGES_MAX - missing)


def next_charge_in(recharged_at: int, now: int) -> int:
    """Seconds until the next charge comes back (0 when full)."""
    pending = max(0, (recharged_at or 0) - now)
    return 0 if pending == 0 else (pending - 1) % ATTACK_CHARGE_SECS + 1


def spend_attack_charge(recharged_at: int, now: int) -> int | None:
    """The new attack_recharged_at after spending one charge, or None when none is left."""
    if attack_charges(recharged_at, now) < 1:
        return None
    return max(recharged_at or 0, now) + ATTACK_CHARGE_SECS
