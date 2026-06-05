"""Game configuration endpoints.

Serves the cost/balance constants the webapp needs so the client never has to
hardcode its own copy. The backend (`game/constants.py`) stays the single source
of truth: players see exactly the costs the server enforces.
"""
from fastapi import APIRouter

from game import constants

router = APIRouter(prefix="/config", tags=["config"])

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
    "MAX_MODULE_BONUS",
    "MAX_MODULE_TOTAL_BALLS",
    "MAX_MODULE_EXCEPTIONAL_BALLS",
    "EXCEPTIONAL_CHANCE",
    "MODULE_GREEN_MULTIPLIER_PER_BONUS",
    "MODULE_ORANGE_OVERCLOCK_PER_BONUS",
    "SHIP_GENERATOR_ENERGY_PER_BONUS",
    "NOVICE_ASCENSION_THRESHOLD",
)


def served_constants() -> dict:
    """Build the constants payload from game.constants."""
    return {name: getattr(constants, name) for name in SERVED_CONSTANTS}


@router.get("/game-constants")
def get_game_constants():
    """Cost/balance constants the client mirrors in its UI labels."""
    return served_constants()
