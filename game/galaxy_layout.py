"""Deterministic galaxy map geometry — the layout IS the gameplay.

There are no clusters here. A node's position is a pure, deterministic function of its id: a
logarithmic-spiral disk — id is assigned to one of GALAXY_ARMS arms, its radius grows as
SPACING*sqrt(id) (uniform disk fill) and its angle is the arm base plus GALAXY_SWIRL*ln(id), a log
spiral with constant pitch — long sweeping arms that look the same at ANY size (turns grow only as
ln N, so it never degenerates into concentric rings the way angle∝sqrt(id) did). The lowest ids are in the center (the oldest
worlds) and the galaxy grows outward by id. A jitter proportional to the (constant) disk spacing —
NOT the radius — gives the arms a constant thickness, so the spiral keeps its shape at any node
count (radius-scaled jitter grew with r and collapsed the disk into noise past ~15k nodes). Edges
connect each node to its nearest neighbors IN SPACE (game/galaxy_generation.py and the one-time
tools/rewire_galaxy.py) and weigh by the drawn distance, so the map a player sees matches the
travel graph.

This module is MIRRORED in webapp/app-map.js (computeGraphLayout). The two must produce the same
positions for the same ids, or the drawn distances stop matching the wired edges. Pure functions
of ids + constants — stable across sessions, no DB.
"""
import math
from statistics import NormalDist

from game.constants import (
    BRIDGE_MIN_WEIGHT,
    DISTANCE_CDF_KNOTS,
    GALAXY_ARMS,
    GALAXY_DISK_SPACING,
    GALAXY_JITTER,
    GALAXY_SWIRL,
    HOP_CENTER_MINUTES,
    HOP_MAX_MINUTES,
    HOP_MIN_MINUTES,
    HOP_SIGMA_MINUTES,
    TRAVEL_SECS_PER_UNIT,
    WEIGHT_PER_UNIT,
)

# Truncated-normal bell over [HOP_MIN, HOP_MAX] minutes used to map a uniform distance percentile
# onto a bell-shaped ETA (precomputed CDFs at the truncation bounds).
_BELL = NormalDist(HOP_CENTER_MINUTES, HOP_SIGMA_MINUTES)
_BELL_LO_CDF = _BELL.cdf(HOP_MIN_MINUTES)
_BELL_HI_CDF = _BELL.cdf(HOP_MAX_MINUTES)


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
        # Logarithmic spiral: angle ∝ ln(id) gives a constant pitch → long sweeping arms that keep the
        # same look at any galaxy size (turns grow only as ln N). Radius stays ∝ sqrt(id) (uniform fill).
        a = (nid % GALAXY_ARMS) * arm_base + GALAXY_SWIRL * math.log(nid + 1.0)
        r = GALAXY_DISK_SPACING * math.sqrt(nid + 0.5)
        # Jitter is a CONSTANT fraction of the disk spacing — NOT of the radius. The disk has uniform
        # density (r ∝ sqrt(id)), so the local node spacing is ~constant; a radius-scaled jitter grew
        # without bound and eventually swamped the arm/turn spacing, collapsing the disk into noise.
        jx = (_hash01(nid * 2 + 1) - 0.5) * GALAXY_JITTER * GALAXY_DISK_SPACING
        jy = (_hash01(nid * 2 + 5) - 0.5) * GALAXY_JITTER * GALAXY_DISK_SPACING
        out[nid] = (math.cos(a) * r + jx, math.sin(a) * r + jy)
    return out


def distance(a: tuple[float, float], b: tuple[float, float]) -> float:
    return math.hypot(a[0] - b[0], a[1] - b[1])


def distance_to_weight(dist: float) -> int:
    """Plain (un-jittered) travel weight for an edge of the given layout distance."""
    return max(BRIDGE_MIN_WEIGHT, round(dist * WEIGHT_PER_UNIT))


def distance_cdf(dist: float) -> float:
    """Baked empirical CDF of edge distances -> percentile in [0, 1] (linear between knots).
    Distances outside the calibrated range clamp to 0 or 1."""
    knots = DISTANCE_CDF_KNOTS
    if dist <= knots[0][0]:
        return 0.0
    if dist >= knots[-1][0]:
        return 1.0
    for (d0, p0), (d1, p1) in zip(knots, knots[1:]):
        if dist <= d1:
            return p0 + (p1 - p0) * (dist - d0) / (d1 - d0)
    return 1.0


def truncated_bell_inverse_cdf(p: float) -> float:
    """Map a percentile p in [0, 1] onto a truncated normal bell over [HOP_MIN, HOP_MAX] minutes
    centered on HOP_CENTER. p=0 -> HOP_MIN, p=1 -> HOP_MAX, p=0.5 -> ~HOP_CENTER."""
    p = 0.0 if p < 0.0 else 1.0 if p > 1.0 else p
    q = _BELL_LO_CDF + p * (_BELL_HI_CDF - _BELL_LO_CDF)
    return _BELL.inv_cdf(q)


def hop_eta_minutes(dist: float) -> float:
    """G(dist): monotonic per-edge ETA in minutes within [HOP_MIN, HOP_MAX] for an edge of the
    given drawn distance. Bell-shaped marginal, monotonic in distance, no global ranking."""
    return truncated_bell_inverse_cdf(distance_cdf(dist))


def edge_weight(pos_a: tuple[float, float], pos_b: tuple[float, float],
                a_id: int, b_id: int) -> int:
    """Stored travel weight for an edge between two node positions.

    The drawn distance is mapped through the monotonic G = truncated_bell_inverse_cdf o distance_cdf
    into an ETA in [HOP_MIN, HOP_MAX] minutes (bell-shaped marginal, longer hops never faster), then
    converted to the stored weight = round(eta_minutes * 60 / TRAVEL_SECS_PER_UNIT), so the ETA and
    Dijkstra paths stay consistent. Pure per-edge function: a_id/b_id are unused (kept for the call
    signature), so on-demand nodes get a stable weight without re-touching existing edges."""
    minutes = hop_eta_minutes(distance(pos_a, pos_b))
    return max(1, round(minutes * 60.0 / TRAVEL_SECS_PER_UNIT))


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
