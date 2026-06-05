"""Deterministic galaxy map geometry — the layout IS the gameplay.

There are no clusters here. A node's position is a pure, deterministic function of its id: a
spiral-arm disk — id is assigned to one of GALAXY_ARMS arms, its radius grows as SPACING*sqrt(id)
(uniform disk fill) and its angle is the arm base plus GALAXY_SWIRL*sqrt(id), so the arms wind
outward into a spiral galaxy with NO overlaps. The lowest ids are in the center (the Doronzo
core) and the galaxy grows outward by id. A jitter proportional to the radius gives the arms a
thickness that widens outward. Edges
connect each node to its nearest neighbors IN SPACE (game/galaxy_generation.py and the one-time
tools/rewire_galaxy.py) and weigh by the drawn distance, so the map a player sees matches the
travel graph.

This module is MIRRORED in webapp/app-map.js (computeGraphLayout). The two must produce the same
positions for the same ids, or the drawn distances stop matching the wired edges. Pure functions
of ids + constants — stable across sessions, no DB.
"""
import math

from game.constants import (
    BRIDGE_MIN_WEIGHT,
    GALAXY_ARMS,
    GALAXY_DISK_SPACING,
    GALAXY_JITTER,
    GALAXY_SWIRL,
    WEIGHT_JITTER,
    WEIGHT_PER_UNIT,
)


def _hash01(n: int) -> float:
    """Deterministic hash -> [0,1). Bit-for-bit mirror of _hash01 in webapp/app-map.js
    (32-bit Math.imul arithmetic), so jittered positions match on client and server."""
    n &= 0xFFFFFFFF
    h = ((n ^ 0x9E3779B9) * 0x85EBCA6B) & 0xFFFFFFFF
    h = ((h ^ (h >> 13)) * 0xC2B2AE35) & 0xFFFFFFFF
    h = (h ^ (h >> 16)) & 0xFFFFFFFF
    return h / 4294967296.0


def node_positions(node_ids) -> dict[int, tuple[float, float]]:
    """Map each node id to its (x, y) on the spiral-arm disk (a pure function of the id alone)."""
    out: dict[int, tuple[float, float]] = {}
    arm_base = 2.0 * math.pi / GALAXY_ARMS
    for nid in set(node_ids):
        a = (nid % GALAXY_ARMS) * arm_base + GALAXY_SWIRL * math.sqrt(nid)
        r = GALAXY_DISK_SPACING * math.sqrt(nid + 0.5)
        jx = (_hash01(nid * 2 + 1) - 0.5) * GALAXY_JITTER * r
        jy = (_hash01(nid * 2 + 5) - 0.5) * GALAXY_JITTER * r
        out[nid] = (math.cos(a) * r + jx, math.sin(a) * r + jy)
    return out


def distance(a: tuple[float, float], b: tuple[float, float]) -> float:
    return math.hypot(a[0] - b[0], a[1] - b[1])


def distance_to_weight(dist: float) -> int:
    """Plain (un-jittered) travel weight for an edge of the given layout distance."""
    return max(BRIDGE_MIN_WEIGHT, round(dist * WEIGHT_PER_UNIT))


def edge_weight(pos_a: tuple[float, float], pos_b: tuple[float, float],
                a_id: int, b_id: int) -> int:
    """Travel weight for an edge between two node positions, with a small deterministic
    per-edge jitter (+/- WEIGHT_JITTER) keyed on the id pair so re-runs reproduce it."""
    lo, hi = (a_id, b_id) if a_id < b_id else (b_id, a_id)
    factor = 1.0 + (_hash01(lo * 73856093 ^ hi) - 0.5) * 2.0 * WEIGHT_JITTER
    return max(BRIDGE_MIN_WEIGHT, round(distance(pos_a, pos_b) * WEIGHT_PER_UNIT * factor))


def nearest_nodes(positions: dict[int, tuple[float, float]], target_id: int, k: int,
                  candidates=None) -> list[int]:
    """Up to k node ids (from candidates, default all) nearest to target IN SPACE, excluding it."""
    if candidates is None:
        candidates = positions.keys()
    target = positions[target_id]
    ranked = sorted(
        (c for c in candidates if c != target_id),
        key=lambda c: distance(positions[c], target),
    )
    return ranked[:k]
