"""Procedural planet terrain — server-side equirectangular height maps.

The 3D planet viewer (webapp/stage/planet-viewer.js) used to evaluate the terrain noise analytically in
GLSL (heavy in the fragment shader). Instead the client now samples a per-planet height map served by the
API; this module generates that height field. It is a pure leaf (numpy only, no DB): the terrain is a
deterministic function of the planet id.

The noise is sampled on the 3D sphere directions (from lat/long), so the equirectangular image is seamless
in longitude (the poles still pinch, which the client's polar ice caps hide). The per-planet parameters and
the type-2 "shaping" mirror the client's planetSeed/terrainHeight so the height distribution still matches
the colour bands (sea level etc.). Output is normalized to [0, 1] where 1.0 == the client's `amplitude`.
"""
import numpy as np

# Default equirectangular resolution. 512x256 is enough for a globe and keeps each cached PNG ~0.17 MB
# (a quarter of 1024x512). Octaves capped to ~the resolution to avoid baking detail finer than the grid.
DEFAULT_W = 512
DEFAULT_H = 256
OCTAVES = 5


def _seed_params(planet_id: int) -> dict:
    """Mirror webapp/stage/planet-viewer.js planetSeed() so each planet keeps its own terrain character."""
    sid = abs(int(planet_id))
    return {
        "period": 0.45 + (sid * 0.217 % 0.35),
        "sharpness": 2.0 + (sid * 0.113 % 1.2),
        "persistence": 0.40 + (sid * 0.073 % 0.18),
        "lacunarity": 1.60 + (sid * 0.051 % 0.60),
    }


def _hash3(ix, iy, iz, seed: int):
    """Vectorised 32-bit integer hash of a lattice cell → float in [0, 1). Masked to 32 bits between steps
    so the int64 multiplies never overflow."""
    h = (ix * np.int64(374761393) + iy * np.int64(668265263) + iz * np.int64(1440662683) + np.int64(seed)) & 0xFFFFFFFF
    h = (h ^ (h >> np.int64(13))) & 0xFFFFFFFF
    h = (h * np.int64(1274126177)) & 0xFFFFFFFF
    h = (h ^ (h >> np.int64(16))) & 0xFFFFFFFF
    return h.astype(np.float64) / 4294967295.0


def _value_noise(P: np.ndarray, seed: int) -> np.ndarray:
    """3D value noise at points P (shape [...,3]) → [-1, 1], trilinear with a smoothstep fade."""
    i = np.floor(P).astype(np.int64)
    f = P - i
    u = f * f * (3.0 - 2.0 * f)
    ix, iy, iz = i[..., 0], i[..., 1], i[..., 2]
    ux, uy, uz = u[..., 0], u[..., 1], u[..., 2]

    def c(dx, dy, dz):
        return _hash3(ix + dx, iy + dy, iz + dz, seed)

    x00 = c(0, 0, 0) + (c(1, 0, 0) - c(0, 0, 0)) * ux
    x10 = c(0, 1, 0) + (c(1, 1, 0) - c(0, 1, 0)) * ux
    x01 = c(0, 0, 1) + (c(1, 0, 1) - c(0, 0, 1)) * ux
    x11 = c(0, 1, 1) + (c(1, 1, 1) - c(0, 1, 1)) * ux
    y0 = x00 + (x10 - x00) * uy
    y1 = x01 + (x11 - x01) * uy
    return (y0 + (y1 - y0) * uz) * 2.0 - 1.0


def _fractal(P: np.ndarray, seed: int, period: float, persistence: float, lacunarity: float,
             octaves: int = OCTAVES) -> np.ndarray:
    """Fractal sum of value-noise octaves, normalized to ~[-1, 1] (mirrors the client's fractal3)."""
    total = np.zeros(P.shape[:-1], dtype=np.float64)
    amp = 1.0
    max_amp = 0.0
    per = period
    for o in range(octaves):
        total += amp * _value_noise(P / per, seed + o * 1013)
        max_amp += amp
        amp *= persistence
        per /= lacunarity
    return total / max_amp if max_amp > 0 else total


def heightmap_equirect(planet_id: int, w: int = DEFAULT_W, h: int = DEFAULT_H) -> np.ndarray:
    """Return an [h, w] float array in [0, 1] — the planet's terrain height, 1.0 == client amplitude."""
    p = _seed_params(planet_id)
    seed = abs(int(planet_id)) & 0xFFFFFFFF

    # Pixel-centre lon/lat → 3D directions on the unit sphere (seamless in longitude).
    lon = (np.arange(w) + 0.5) / w * (2.0 * np.pi)
    lat = (np.arange(h) + 0.5) / h * np.pi
    lon2, lat2 = np.meshgrid(lon, lat)
    x = np.sin(lat2) * np.cos(lon2)
    y = np.cos(lat2)
    z = np.sin(lat2) * np.sin(lon2)
    P = np.stack([x, y, z], axis=-1)

    # Per-planet domain offset (mirrors the client's uOff) for extra variety.
    sid = abs(int(planet_id)) % 1000
    uoff = np.array([(sid * 0.137) % 3.0, (sid * 0.251) % 3.0, (sid * 0.493) % 3.0])

    n = _fractal(P + uoff, seed, p["period"], p["persistence"], p["lacunarity"], OCTAVES)
    # Marked relief: stretch the contrast (more extreme highs/lows → evident mountains and valleys, not a
    # flat low-bias plain), then a gentle per-planet peak shaping. Result fills most of [0, 1].
    h01 = np.clip((n + 1.0) * 0.5, 0.0, 1.0)
    h01 = np.clip((h01 - 0.38) * 1.7 + 0.38, 0.0, 1.0)
    exp = 1.15 + (p["sharpness"] - 2.0) * 0.12
    return np.power(h01, exp).astype(np.float64)
