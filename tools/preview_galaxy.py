"""Render the galaxy layout to a PNG so map shapes can be judged without deploying + rewiring.

Pure geometry from game/galaxy_layout (node_positions formula) + the same nearest-neighbour wiring the
generator/rewire use, drawn with Pillow: faint edges + arm-coloured node dots. Parameters (arms, swirl,
jitter) can be overridden to preview alternatives before committing them to game/constants.py.

Usage:
    python tools/preview_galaxy.py                 # 2x2 grid: current constants + 3 alternatives
    python tools/preview_galaxy.py 4000 5 0.25 1.5 # single: N arms swirl jitter
"""
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from PIL import Image, ImageDraw

from game.galaxy_layout import _hash01
from game.constants import (
    GALAXY_ARMS, GALAXY_SWIRL, GALAXY_DISK_SPACING, GALAXY_JITTER,
    BRIDGE_NEIGHBORS_MIN, BRIDGE_NEIGHBORS_MAX,
)

SPACING = GALAXY_DISK_SPACING
ARM_COLORS = [(0, 200, 230), (255, 170, 60), (120, 230, 120), (230, 120, 200), (180, 180, 255)]


def _positions(ids, arms, swirl, jitter):
    arm_base = 2 * math.pi / arms
    out = {}
    for nid in ids:
        a = (nid % arms) * arm_base + swirl * math.log(nid + 1.0)   # log spiral (matches node_positions)
        r = SPACING * math.sqrt(nid + 0.5)
        jx = (_hash01(nid * 2 + 1) - 0.5) * jitter * SPACING
        jy = (_hash01(nid * 2 + 5) - 0.5) * jitter * SPACING
        out[nid] = (math.cos(a) * r + jx, math.sin(a) * r + jy)
    return out


def _k(nid):
    span = BRIDGE_NEIGHBORS_MAX - BRIDGE_NEIGHBORS_MIN + 1
    return BRIDGE_NEIGHBORS_MIN + int(_hash01(nid * 2 + 3) * span)


def _edges(ids, pos, window=2048):
    edges = set()
    for nid in ids:
        cand = [i for i in ids if i != nid and nid - window < i <= nid] or [i for i in ids if i != nid]
        cand.sort(key=lambda o: (pos[o][0] - pos[nid][0]) ** 2 + (pos[o][1] - pos[nid][1]) ** 2)
        for p in cand[:_k(nid)]:
            edges.add((min(nid, p), max(nid, p)))
    return edges


def render(ids, arms, swirl, jitter, size=560):
    pos = _positions(ids, arms, swirl, jitter)
    edges = _edges(ids, pos)
    xs = [p[0] for p in pos.values()]; ys = [p[1] for p in pos.values()]
    minx, maxx, miny, maxy = min(xs), max(xs), min(ys), max(ys)
    span = max(maxx - minx, maxy - miny) or 1
    pad = 24
    scale = (size - 2 * pad) / span
    cx = (minx + maxx) / 2; cy = (miny + maxy) / 2
    def px(p):
        return (size / 2 + (p[0] - cx) * scale, size / 2 - (p[1] - cy) * scale)
    img = Image.new("RGB", (size, size), (6, 10, 16))
    d = ImageDraw.Draw(img)
    for a, b in edges:
        ax, ay = px(pos[a]); bx, by = px(pos[b])
        d.line((ax, ay, bx, by), fill=(40, 60, 78), width=1)
    for nid, p in pos.items():
        x, y = px(p); c = ARM_COLORS[nid % arms % len(ARM_COLORS)]
        d.ellipse((x - 1.3, y - 1.3, x + 1.3, y + 1.3), fill=c)
    d.text((8, 8), f"arms={arms} swirl={swirl} jitter={jitter}  N={len(ids)}", fill=(220, 235, 245))
    cross = sum(1 for a, b in edges if a % arms != b % arms)
    d.text((8, 22), f"edges={len(edges)} cross-arm={cross} ({100*cross/max(1,len(edges)):.1f}%)", fill=(150, 175, 190))
    return img


def main():
    args = sys.argv[1:]
    if len(args) >= 4:
        N, arms, swirl, jitter = int(args[0]), int(args[1]), float(args[2]), float(args[3])
        ids = list(range(1, N + 1))
        out = "galaxy_preview.png"
        render(ids, arms, swirl, jitter, size=900).save(out)
        print(f"wrote {out}")
        return
    N = int(args[0]) if args else 3500
    ids = list(range(1, N + 1))
    variants = [
        ("current", GALAXY_ARMS, GALAXY_SWIRL, GALAXY_JITTER),
        ("fuller-4arm", 4, 0.28, 1.5),
        ("5arm", 5, 0.2, 1.0),
        ("organic-4arm", 4, 0.38, 2.2),
    ]
    cell = 560
    grid = Image.new("RGB", (cell * 2, cell * 2), (0, 0, 0))
    for i, (_, arms, swirl, jitter) in enumerate(variants):
        sub = render(ids, arms, swirl, jitter, size=cell)
        grid.paste(sub, ((i % 2) * cell, (i // 2) * cell))
    out = "galaxy_preview.png"
    grid.save(out)
    print(f"wrote {out}  ({grid.size[0]}x{grid.size[1]})")


if __name__ == "__main__":
    main()
