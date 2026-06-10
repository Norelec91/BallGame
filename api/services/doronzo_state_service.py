"""Helpers for Doronzo conquest counters and global campaign state."""
import time
from typing import Optional

from game.galaxy_generation import DORONZO_EMPIRE_USERNAME
from models import GameState, Planet, Player
from api.services.after_commit import broadcast_after_commit, publish_after_commit

GLOBAL_GAME_STATE_ID = 1


def ensure_global_game_state(db=None) -> GameState:
    """Ensure the singleton global state row exists."""
    if db is None:
        from database import get_db

        with get_db() as owned_db:
            return ensure_global_game_state(owned_db)

    state = db.get(GameState, GLOBAL_GAME_STATE_ID)
    if state is None:
        state = GameState(id=GLOBAL_GAME_STATE_ID)
        db.add(state)
        db.flush()
    return state


def enforce_doronzo_last_planet_capital(db) -> None:
    """Keep the Doronzo Empire's last world alive: when the empire is down to a single planet, mark
    it a capital so players can no longer conquer it (the empire is never wiped out entirely); when
    it holds more than one, clear the flag again so a recovered empire has no protected capital.
    Call wherever the empire's planet count changes (a player taking a Doronzo world, or a Doronzo
    raid taking a player's)."""
    npc = db.query(Player).filter(Player.username == DORONZO_EMPIRE_USERNAME).first()
    if npc is None:
        return
    planets = db.query(Planet).filter(Planet.owner_id == npc.id).all()
    if len(planets) == 1:
        if not planets[0].is_capital:
            planets[0].is_capital = True
    else:
        for planet in planets:
            if planet.is_capital:
                planet.is_capital = False


def is_doronzo_owner(db, owner_id: Optional[int]) -> bool:
    if owner_id is None:
        return False
    return db.query(Player.id).filter(
        Player.id == owner_id,
        Player.username == DORONZO_EMPIRE_USERNAME,
    ).first() is not None


def doronzo_status_payload(db) -> dict:
    state = db.get(GameState, GLOBAL_GAME_STATE_ID)
    if state is None or state.last_doronzo_conqueror_id is None:
        return {
            "last_conqueror_id": None,
            "last_conqueror_username": None,
            "last_planet_id": None,
            "last_conquest_at": None,
        }

    player = state.last_doronzo_conqueror or db.get(Player, state.last_doronzo_conqueror_id)
    return {
        "last_conqueror_id": state.last_doronzo_conqueror_id,
        "last_conqueror_username": player.username if player is not None else None,
        "last_planet_id": state.last_doronzo_conquered_planet_id,
        "last_conquest_at": state.last_doronzo_conquest_at,
    }


def record_doronzo_conquest(db, player_id: int, planet_id: int, now: Optional[int] = None) -> None:
    """Increment the player's Doronzo counter and update the global last-conqueror state."""
    now = int(now if now is not None else time.time())

    player = (
        db.query(Player)
        .populate_existing()
        .filter(Player.id == player_id)
        .with_for_update()
        .one_or_none()
    )
    if player is None:
        return
    player.doronzo_planets_conquered = (player.doronzo_planets_conquered or 0) + 1

    state = (
        db.query(GameState)
        .populate_existing()
        .filter(GameState.id == GLOBAL_GAME_STATE_ID)
        .with_for_update()
        .one_or_none()
    )
    if state is None:
        state = GameState(id=GLOBAL_GAME_STATE_ID)
        db.add(state)

    state.last_doronzo_conqueror_id = player.id
    state.last_doronzo_conquered_planet_id = planet_id
    state.last_doronzo_conquest_at = now
    db.flush()

    publish_after_commit(
        db,
        player.id,
        "player",
        {"id": player.id, "doronzo_planets_conquered": player.doronzo_planets_conquered},
    )
    broadcast_after_commit(db, "doronzo_status", doronzo_status_payload(db))
