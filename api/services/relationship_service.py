"""Player<->NPC relationship orchestration.

Bridges the pure rules (game/relationships, game/npc_players) and persistence
(repositories/relationships): applying a hostile-act penalty, the offensive hostility check, and
the client-facing payload. Player-facing notifications stay in English (per the project
convention); only the announcer/conquister text is Italian."""
from game.npc_players import NPC_PLAYERS, NPCPlayer
from game.relationships import effective_relationship, is_hostile, penalized_base
from models import Player
from repositories.notifications import add_notification
from repositories.relationships import get_value, upsert_value
from api.notification_messages import npc_relationship_changed_notice
from api.services.after_commit import publish_after_commit


def npc_is_hostile(db, npc_player: NPCPlayer, player: Player) -> bool:
    """Whether this NPC currently treats the player as a raid target (effective standing <= 0)."""
    stored = get_value(db, player.id, npc_player.npc_id)
    return is_hostile(effective_relationship(npc_player, player.ascension or 0, stored))


def relationships_payload(db, player: Player) -> list[dict]:
    """The player's standing with every NPC, for the relationships endpoint and the live push."""
    out = []
    for npc_player in NPC_PLAYERS:
        stored = get_value(db, player.id, npc_player.npc_id)
        value = effective_relationship(npc_player, player.ascension or 0, stored)
        out.append({
            "key": npc_player.key,
            "npc_id": npc_player.npc_id,
            "name": npc_player.username,
            "value": value,
            "hostile": is_hostile(value),
        })
    return out


def apply_relationship_penalty(db, attacker_id: int, npc_player: NPCPlayer, now: int | None = None) -> None:
    """Lower the attacker's standing with this NPC by one hostile act (a ship attack or a conquest
    attempt). Notifies the player and pushes the refreshed standings only when the visible
    (effective) value actually changes — a no-op for NPC attackers or once already at the floor
    (e.g. TheConquister)."""
    if attacker_id is None or attacker_id < 0:
        return  # only real players accrue NPC hostility
    attacker = db.get(Player, attacker_id)
    if attacker is None:
        return
    ascension = attacker.ascension or 0
    stored = get_value(db, attacker_id, npc_player.npc_id)
    before = effective_relationship(npc_player, ascension, stored)
    new_base = penalized_base(npc_player, stored)
    upsert_value(db, attacker_id, npc_player.npc_id, new_base, now)
    after = effective_relationship(npc_player, ascension, new_base)
    if after == before:
        return  # already floored: nothing the player can see changed
    became_hostile = before > 0 and after <= 0
    add_notification(
        db, attacker_id,
        npc_relationship_changed_notice(npc_player.username, after, became_hostile),
        push=False,  # a frequent, low-urgency event: in-app toast only, no device push spam
    )
    publish_after_commit(db, attacker_id, "npc_relationships", {"relationships": relationships_payload(db, attacker)})
