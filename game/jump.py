"""Pure rules for waypoint jumps (UO-style recall). DB-free."""
from game.constants import JUMP_ENERGY_COST


def jump_energy_cost() -> int:
    """Energy a ship spends to jump. A flat cost — the full charge of a level-1 battery — regardless of
    distance, so any jump always burns a starter battery's worth of energy."""
    return JUMP_ENERGY_COST
