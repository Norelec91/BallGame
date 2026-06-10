from typing import Optional

from models import Planet, Player


def player_by_id(db, uid: int) -> Optional[Player]:
    return db.query(Player).filter(Player.id == uid).first()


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
