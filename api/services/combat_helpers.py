"""Shared guards for combat-related action services."""
from fastapi import HTTPException

import time

from game.protection import is_novice_protected, same_faction
from game.economy import ship_battery_capacity
from game.stamina import attack_energy_cost, next_charge_in, spend_attack_charge
from models import Planet, Player, Ship
from repositories.notifications import add_notification
from api.notification_messages import novice_protection_ended_notice
from api.announcement_messages import novice_protection_ended
from api.services.telegram_announce_service import announce


def require_ready_to_fight(ship: Ship, verb: str) -> None:
    """Reject ships that are traveling or too damaged to perform a combat action."""
    if ship.arrival_epoch_seconds != 0:
        raise HTTPException(status_code=400, detail=f"Cannot {verb} while traveling")
    if ship.hp <= 1:
        raise HTTPException(status_code=400, detail=f"Ship is too damaged to {verb}")


def require_target_attackable(db, owner_id, verb: str, attacker_id=None) -> None:
    """Reject aggression against a player still under novice protection, or against an ally of the
    attacker (same faction).

    `owner_id` is the target's owner (ship or planet); unowned targets are always
    attackable. `attacker_id` is the aggressor's owner. `verb` is the past-tense action for the error,
    e.g. "attacked".
    """
    if owner_id is None:
        return
    owner = db.get(Player, owner_id)
    if owner is not None and is_novice_protected(owner):
        raise HTTPException(
            status_code=400,
            detail=f"{owner.username} is under novice protection and cannot be {verb}",
        )
    attacker = db.get(Player, attacker_id) if attacker_id is not None else None
    if owner is not None and same_faction(owner, attacker):
        raise HTTPException(
            status_code=400,
            detail=f"{owner.username} is in your faction and cannot be {verb}",
        )


def require_not_sanctuary(db, node_id, verb: str) -> None:
    """Reject combat at a sanctuary planet's node (a safe zone). `verb` is the infinitive for the
    error, e.g. "attack" / "conquer". A node with no planet, or a non-sanctuary planet, is allowed."""
    if node_id is None:
        return
    planet = db.query(Planet).filter(Planet.node_id == node_id).first()
    if planet is not None and planet.is_sanctuary:
        raise HTTPException(status_code=400, detail=f"Cannot {verb} at a sanctuary")


def forfeit_protection(db, attacker_owner_id) -> None:
    """A protected player who commits aggression permanently waives their shield."""
    if attacker_owner_id is None:
        return
    attacker = db.get(Player, attacker_owner_id)
    if attacker is not None and not attacker.combat_unlocked and is_novice_protected(attacker):
        attacker.combat_unlocked = True
        add_notification(db, attacker.id, novice_protection_ended_notice())
        announce(db, novice_protection_ended(attacker.username))


def spend_attack_charge_or_400(db, ship: Ship) -> None:
    """Pay for a ship attack or a conquest attempt (game/stamina.py): one attack charge and
    attack_energy_cost of the battery. Refuse the action, changing nothing, when either is short."""
    now = int(time.time())
    energy_cost = attack_energy_cost(ship_battery_capacity(db, ship))
    if (ship.energy or 0) < energy_cost:
        raise HTTPException(status_code=400, detail=f"Not enough energy to attack (need {energy_cost:,})")
    new_at = spend_attack_charge(ship.attack_recharged_at or 0, now)
    if new_at is None:
        wait = next_charge_in(ship.attack_recharged_at or 0, now)
        raise HTTPException(
            status_code=400,
            detail=f"No attack charges left: the next one is back in {(wait + 59) // 60} min",
        )
    ship.attack_recharged_at = new_at
    ship.energy = (ship.energy or 0) - energy_cost
