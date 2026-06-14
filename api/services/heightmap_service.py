"""Serve per-planet terrain height maps as PNGs (see game/terrain.py).

The client (webapp/stage/planet-viewer.js) loads `/planets/{id}/heightmap.png` and displaces the globe
from it. Height is packed into the R (high byte) and G (low byte) channels so the 16-bit precision survives
the browser's 8-bit PNG decode (a single 8-bit channel would terrace the displacement). The map is a pure
function of the planet id, so it is generated once and cached on disk (+ a small in-memory LRU); no DB.
"""
import io
import os
import threading
from collections import OrderedDict

import numpy as np
from PIL import Image

from game.terrain import DEFAULT_H, DEFAULT_W, heightmap_equirect

# Bump when the terrain algorithm changes (game/terrain.py) so cached PNGs regenerate instead of serving
# the old shape. The client appends the same ?v= to the URL so browsers refetch too.
_MAP_VERSION = 2
_CACHE_DIR = os.path.join("cache", "heightmaps")
_MEM_MAX = 32
# Disk-cache budget (MB). The folder is pruned (least-recently-used by mtime) back under this whenever a
# new map is written, so it can never grow without bound. Override with HEIGHTMAP_CACHE_MB.
_DISK_MAX_BYTES = int(float(os.getenv("HEIGHTMAP_CACHE_MB", "200")) * 1024 * 1024)
_mem: "OrderedDict[str, bytes]" = OrderedDict()
_lock = threading.Lock()


def _prune_disk() -> None:
    """Keep the on-disk cache under _DISK_MAX_BYTES, deleting the oldest (least-recently-touched) files."""
    if _DISK_MAX_BYTES <= 0:
        return
    try:
        files = []
        total = 0
        for name in os.listdir(_CACHE_DIR):
            if not name.endswith(".png"):
                continue
            p = os.path.join(_CACHE_DIR, name)
            try:
                st = os.stat(p)
            except OSError:
                continue
            files.append((st.st_mtime, st.st_size, p))
            total += st.st_size
        if total <= _DISK_MAX_BYTES:
            return
        files.sort()  # oldest mtime first
        for _mtime, size, p in files:
            if total <= _DISK_MAX_BYTES:
                break
            try:
                os.remove(p)
                total -= size
            except OSError:
                pass
    except OSError:
        pass


def _render_png(planet_id: int, w: int, h: int) -> bytes:
    hgt = heightmap_equirect(planet_id, w, h)               # [h, w] in [0, 1]
    v = np.clip(hgt * 65535.0, 0.0, 65535.0).astype(np.uint16)
    rgb = np.zeros((h, w, 3), dtype=np.uint8)
    rgb[..., 0] = (v >> 8).astype(np.uint8)                 # high byte → R
    rgb[..., 1] = (v & 0xFF).astype(np.uint8)               # low byte  → G
    buf = io.BytesIO()
    Image.fromarray(rgb, "RGB").save(buf, format="PNG", optimize=False)
    return buf.getvalue()


def get_heightmap_png(planet_id: int, w: int = DEFAULT_W, h: int = DEFAULT_H) -> bytes:
    """PNG bytes of the planet's height map; generated once, then served from the disk / memory cache."""
    key = f"{int(planet_id)}_{w}x{h}_v{_MAP_VERSION}"
    with _lock:
        hit = _mem.get(key)
        if hit is not None:
            _mem.move_to_end(key)
            return hit

    path = os.path.join(_CACHE_DIR, key + ".png")
    data = None
    if os.path.exists(path):
        try:
            with open(path, "rb") as f:
                data = f.read()
            os.utime(path, None)   # touch → keep recently-served maps from being pruned (LRU)
        except OSError:
            data = None
    if data is None:
        data = _render_png(planet_id, w, h)
        try:
            os.makedirs(_CACHE_DIR, exist_ok=True)
            tmp = path + ".tmp"
            with open(tmp, "wb") as f:
                f.write(data)
            os.replace(tmp, path)
            _prune_disk()          # keep the folder under the disk budget
        except OSError:
            pass  # disk cache is best-effort; the memory cache still serves it

    with _lock:
        _mem[key] = data
        _mem.move_to_end(key)
        while len(_mem) > _MEM_MAX:
            _mem.popitem(last=False)
    return data
