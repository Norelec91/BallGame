from typing import Optional

from sqlalchemy import func

from models import Planet, Player


def player_by_id(db, uid: int) -> Optional[Player]:
    return db.query(Player).filter(Player.id == uid).first()


def allocate_npc_id(db) -> int:
    """Allocate the next id for an NPC player. NPCs live in the negative id space — real players
    keep their positive autoincrement ids — assigned decreasing from -1: the Doronzo Empire is -1,
    the next NPC -2, and so on. Returns min(all ids, 0) - 1, so the first NPC on a fresh database is
    -1 and each subsequent NPC sits one below the current lowest id."""
    lowest = db.query(func.min(Player.id)).scalar()
    return min(lowest if lowest is not None else 0, 0) - 1


def onboarding_owner_ids(db) -> set[int]:
    """Player ids still in onboarding: they own a capital but still hold an unclaimed private
    tutorial colony. Their capital and ship stay hidden from other players until they finish
    onboarding (claim), which releases the colony and drops them from this set. Pre-onboarding
    and NPC players never hold such a colony, so they are never hidden."""
    rows = (
        db.query(Planet.tutorial_owner_id)
        .filter(Planet.owner_id.is_(None), Planet.tutorial_owner_id.isnot(None))
        .distinct()
        .all()
    )
    return {r[0] for r in rows}
