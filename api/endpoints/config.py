"""Game configuration endpoints.

Serves the cost/balance constants the webapp needs so the client never has to
hardcode its own copy. The backend (`game/constants.py`) stays the single source
of truth: players see exactly the costs the server enforces.
"""
import os

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from api.database import get_db
from api.schemas.doronzo import DoronzoStatusResponse
from api.services.npc_player_service import doronzo_status_payload
from game import constants

router = APIRouter(prefix="/config", tags=["config"])

# Ambient soundtrack: the webapp rotates through every audio file dropped into
# webapp/sounds/music/. The browser can't list a directory, so the backend (which
# already serves that folder) exposes the file list here.
_MUSIC_DIR = os.path.join(
    os.path.dirname(os.path.dirname(os.path.dirname(__file__))),
    "webapp", "sounds", "music",
)
_MUSIC_EXTS = (".mp3", ".ogg", ".m4a", ".opus", ".wav")

# The curated set of balance constants exposed to the client. Keep this list in
# sync with what the webapp actually displays; the startup consistency check
# (api/services/client_constants_check.py) reuses it to compare against the
# client's fallback defaults.
SERVED_CONSTANTS = (
    "TERRAFORM_ENERGY_COST",
    "BIO_ENERGY_COST",
    "CLAIM_RED_BALL_COST",
    "CRAFT_RED_PER_BONUS",
    "CRAFT_RED_FACTOR",
    "CRAFT_YELLOW_PER_BONUS",
    "CRAFT_ORANGE_PER_BONUS",
    "CRAFT_BLUE_PER_BONUS",
    "CRAFT_GREEN_PER_BONUS",
    "CREATE_USABLE_ITEM_COST",
    "MAX_MODULE_BONUS",
    "MAX_MODULE_TOTAL_BALLS",
    "MAX_MODULE_EXCEPTIONAL_BALLS",
    "EXCEPTIONAL_CHANCE",
    "MODULE_GREEN_MULTIPLIER_PER_BONUS",
    "MODULE_BLUE_OVERCLOCK_PER_BONUS",
    "OVERVOLT_OUTPUT_BONUS",
    "OVERVOLT_STRAIN_PER_BONUS",
    "SHIP_GENERATOR_ENERGY_PER_BONUS",
    "NOVICE_ASCENSION_THRESHOLD",
    "MAX_SHIP_LEVEL",
    "JUMP_CHARGE_SECS",
)


def served_constants() -> dict:
    """Build the constants payload from game.constants."""
    return {name: getattr(constants, name) for name in SERVED_CONSTANTS}


@router.get("/game-constants")
def get_game_constants():
    """Cost/balance constants the client mirrors in its UI labels."""
    return served_constants()


@router.get("/doronzo-status", response_model=DoronzoStatusResponse)
def get_doronzo_status(db: Session = Depends(get_db)):
    """Global Doronzo campaign state."""
    return DoronzoStatusResponse(**doronzo_status_payload(db))


@router.get("/music-tracks")
def get_music_tracks() -> list[str]:
    """Sorted filenames of the ambient soundtrack tracks in webapp/sounds/music/.

    Adding or removing a file in that folder is enough to change the in-game
    rotation; no code change or redeploy of the client is needed.
    """
    try:
        names = [
            name
            for name in os.listdir(_MUSIC_DIR)
            if name.lower().endswith(_MUSIC_EXTS)
            and os.path.isfile(os.path.join(_MUSIC_DIR, name))
        ]
    except OSError:
        return []
    return sorted(names)
