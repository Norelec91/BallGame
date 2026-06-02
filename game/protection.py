"""Novice PvP protection rule.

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
