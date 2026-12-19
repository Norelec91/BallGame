"""Shared NPC-player helpers: owner->NPC resolution and last-planet capital protection."""
from typing import Optional

from game.constants import CAPITAL_BALL_COLOR
from game.npc_players import NPCPlayer, npc_player_for_username
from models import Planet, Player


def npc_player_of_owner(db, owner_id: Optional[int]) -> Optional[NPCPlayer]:
    """The NPC that owns this planet/ship, or None for a human player / unclaimed. NPCs live in the
    negative id space, so only negative ids are looked up."""
    if owner_id is None or owner_id >= 0:
        return None
    username = db.query(Player.username).filter(Player.id == owner_id).scalar()
    return npc_player_for_username(username)


def enforce_npc_last_planet_capital(db, npc_player: Optional[NPCPlayer]) -> None:
    """Keep an NPC's last world alive: when the NPC is down to a single planet, mark it a capital so
    players can no longer conquer it (the NPC is never wiped out entirely); when it holds more than
    one, clear the flag again so a recovered NPC has no protected capital. Like a player's capital, that
    last world produces CAPITAL_BALL_COLOR (gray) balls, so the NPC can always pay for its repairs and
    claims and is never stuck as a wreck. A no-op when npc_player is
    None. Call wherever the NPC's planet count changes (a player taking one of its worlds, or one of
    its raids taking a player's)."""
    if npc_player is None:
        return
    npc = db.query(Player).filter(Player.username == npc_player.username).first()
    if npc is None:
        return
    planets = db.query(Planet).filter(Planet.owner_id == npc.id).all()
    if len(planets) == 1:
        if not planets[0].is_capital:
            planets[0].is_capital = True
        if planets[0].ball_color != CAPITAL_BALL_COLOR:
            planets[0].ball_color = CAPITAL_BALL_COLOR
    else:
        for planet in planets:
            if planet.is_capital:
                planet.is_capital = False
