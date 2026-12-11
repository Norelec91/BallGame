"""PvP protection rules: novice protection, and no fighting within a faction.

A player is shielded from asynchronous aggression (ship attacks, boarding, planet
conquest, enemy terraforming) while still in the early game. Protection lasts
until the player either crosses `NOVICE_ASCENSION_THRESHOLD` through normal
progress or commits an act of aggression, which permanently sets
`combat_unlocked` and waives the shield.

Pure rule: callers pass a Player-like object (anything exposing `ascension` and
`combat_unlocked`), so the same check serves the API layer and response schemas.
"""
from .constants import NOVICE_ASCENSION_THRESHOLD


def is_novice_protected(player) -> bool:
    if player is None:
        return False
    if getattr(player, "combat_unlocked", False):
        return False
    return (getattr(player, "ascension", 0) or 0) < NOVICE_ASCENSION_THRESHOLD


def same_faction(a, b) -> bool:
    """Whether two Player-like objects (anything exposing `faction_id`) are allies in one faction, who
    may not attack each other's ships or conquer or terraform each other's worlds."""
    fa = getattr(a, "faction_id", None) if a is not None else None
    fb = getattr(b, "faction_id", None) if b is not None else None
    return fa is not None and fa == fb
