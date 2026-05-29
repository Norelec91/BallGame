"""Shared guards for combat-related action services."""
from fastapi import HTTPException

from models import Ship


def require_ready_to_fight(ship: Ship, verb: str) -> None:
    """Reject ships that are traveling or too damaged to perform a combat action."""
    if ship.arrival_epoch_seconds != 0:
        raise HTTPException(status_code=400, detail=f"Cannot {verb} while traveling")
    if ship.hp <= 1:
        raise HTTPException(status_code=400, detail=f"Ship is too damaged to {verb}")
