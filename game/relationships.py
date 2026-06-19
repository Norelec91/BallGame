"""Pure player<->NPC relationship math (DB-free).

A player's standing with an NPC is `effective_relationship`: the player's stored base for that NPC
(game/npc_players.NPCPlayer.base_relationship by default, lowered by hostile acts) plus the NPC's
ascension factor times the player's ascension, clamped to [RELATIONSHIP_MIN, RELATIONSHIP_MAX]. The
NPC treats the player as hostile (a valid raid target) only while the effective standing is <= 0.

Like game/npc_players, this module is config/math only: it takes the NPCPlayer, the player's
ascension, and the stored base (or None for "still at base") — never a DB session.
"""
from .constants import (
    ASCENSION_RELATIONSHIP_DIVISOR,
    RELATIONSHIP_ATTACK_PENALTY,
    RELATIONSHIP_MAX,
    RELATIONSHIP_MIN,
)
from .npc_players import NPCPlayer


def _clamp(value: int) -> int:
    return max(RELATIONSHIP_MIN, min(RELATIONSHIP_MAX, value))


def stored_base(npc_player: NPCPlayer, value: int | None) -> int:
    """The persisted base standing: the stored value, or the NPC's starting base when unset."""
    return npc_player.base_relationship if value is None else value


def effective_relationship(npc_player: NPCPlayer, ascension: int, value: int | None) -> int:
    """The player's standing with this NPC: stored base + ascension factor * (ascension / divisor),
    clamped. The divisor keeps a high ascension from instantly saturating the standing to the clamp."""
    base = stored_base(npc_player, value)
    scaled = (ascension or 0) // ASCENSION_RELATIONSHIP_DIVISOR
    return _clamp(base + npc_player.ascension_relationship_factor * scaled)


def is_hostile(effective: int) -> bool:
    """An NPC raids a player only while their effective standing is <= 0."""
    return effective <= 0


def penalized_base(npc_player: NPCPlayer, value: int | None) -> int:
    """The new stored base after one hostile act: lowered by the penalty, floored at the minimum.
    (Penalties only lower the standing, so no upper clamp is needed here.)"""
    return max(RELATIONSHIP_MIN, stored_base(npc_player, value) - RELATIONSHIP_ATTACK_PENALTY)
