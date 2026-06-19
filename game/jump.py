"""Pure rules for waypoint jumps (UO-style recall). DB-free: the service computes the dijkstra path
weight and passes it in; everything here is a plain function of that weight and the tunable constants."""
from game.constants import JUMP_ENERGY_PER_WEIGHT


def jump_energy_cost(total_weight: int) -> int:
    """Energy a ship must spend to jump along a route of the given total graph weight. Scales linearly
    with distance, so a far jump costs more and is impossible when it exceeds the battery charge."""
    return max(1, int(JUMP_ENERGY_PER_WEIGHT * max(0, total_weight)))
