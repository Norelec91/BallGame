"""Galaxy map snapshots for the Telegram /mappa command.

Renders the current galaxy as a PNG in the same visual style as the webapp map
overview (drawMap in webapp/app-map.js) and posts it to a Telegram chat via
sendPhoto. Geometry comes from game/galaxy_layout.node_positions — the exact
layout the webapp mirrors — so the picture matches what players see on the web.

Like the announcer, delivery is fire-and-forget in a daemon thread and never
raises into the caller; the DB is read through a short-lived session opened
here (the conquister poller that routes /mappa stays DB-free). The caption and
the legend labels are player-facing Telegram text, so they are intentionally
in Italian (see CLAUDE.md); code and comments stay in English.
"""
import io
import logging
import os
import threading
import time
import urllib.error
import urllib.request
import uuid

from PIL import Image, ImageDraw, ImageFont

from game.constants import PLAYER_COLORS as _PLAYER_COLORS

logger = logging.getLogger(__name__)

TELEGRAM_BOT_TOKEN = os.getenv("TELEGRAM_BOT_TOKEN", "")

_API_TIMEOUT_SECONDS = 30

# ── Palette ──────────────────────────────────────────────────────────────────
# The player palette is the canonical game.constants.PLAYER_COLORS (imported above), mirrored by
# the webapp's PLAYER_COLORS in app-core.js. The rest mirror the CSS theme variables in style.css.
_GAIA_COLOR = "#ffffff"      # neutral (unclaimed) planets
_BG = "#0d1f2d"              # --bg
_PANEL = "#142436"           # --bg-panel (legend background)
_TEXT_MUTED = "#7aaabb"      # --text-muted (starfield, non-planet nodes)
_TEXT_BRIGHT = "#d0eaf8"     # --text-bright (legend text)

# Final image size; drawn at 2x and downscaled (Pillow has no antialiasing on
# primitives, supersampling gives the web map's smooth dots and lines).
_SIZE = 1600
_SS = 2


def _hex(color: str, alpha: int = 255) -> tuple:
    return (int(color[1:3], 16), int(color[3:5], 16), int(color[5:7], 16), alpha)


def _player_color(owner_id: int, color_index: int | None = None) -> str:
    """Same mapping as playerColor in app-core.js: a player who picked a color uses that 1-based
    palette index (color_index); otherwise real players (id >= 0) walk the palette from the front
    (id 1 -> color 1) and NPC players (id < 0) walk it from the back (-1 -> last color, -2 ->
    second to last, ...). Both directions wrap."""
    n = len(_PLAYER_COLORS)
    if color_index is not None and 1 <= color_index <= n:
        return _PLAYER_COLORS[color_index - 1]
    if owner_id < 0:
        return _PLAYER_COLORS[(n - 1) - ((-owner_id - 1) % n)]
    return _PLAYER_COLORS[(owner_id - 1) % n]


def _font(size: int):
    for name in ("DejaVuSans.ttf", "arial.ttf", "segoeui.ttf"):
        try:
            return ImageFont.truetype(name, size)
        except Exception:
            continue
    return ImageFont.load_default()


# ── Data (own short-lived session; plain structures out) ────────────────────

def _fetch_map_data() -> dict | None:
    """Read the galaxy from the DB into plain structures for the renderer.

    Visibility mirrors the webapp's public view of the map: hidden tutorial
    colonies (unclaimed, tutorial-reserved planets) and the capitals of players
    still in onboarding are not drawn — same rules as visible_planets_query for
    a generic viewer, without a viewer of our own.
    """
    from database import get_db
    from models import NodeConnection, Planet, Player, SpaceNode
    from repositories.players import onboarding_owner_ids

    try:
        with get_db() as db:
            node_rows = db.query(SpaceNode.id, SpaceNode.type).all()
            edge_rows = db.query(NodeConnection.node_a_id, NodeConnection.node_b_id).all()
            hidden_owner_ids = onboarding_owner_ids(db)
            planet_rows = (
                db.query(Planet.node_id, Planet.owner_id, Planet.is_capital)
                .filter(Planet.tutorial_owner_id.is_(None))
                .all()
            )
            owner_ids = {p[1] for p in planet_rows if p[1] is not None} - hidden_owner_ids
            owner_rows = (
                db.query(Player.id, Player.username, Player.color_index)
                .filter(Player.id.in_(owner_ids))
                .all()
                if owner_ids else []
            )
        return {
            "nodes": [(int(i), t) for i, t in node_rows],
            "edges": [(int(a), int(b)) for a, b in edge_rows],
            "planets": [
                (int(n), int(o) if o is not None else None, bool(c))
                for n, o, c in planet_rows
                if o is None or o not in hidden_owner_ids
            ],
            "owner_names": {int(i): u for i, u, _ci in owner_rows},
            # Per-owner chosen palette index (1-based), only for owners who picked one.
            "owner_colors": {int(i): int(ci) for i, _u, ci in owner_rows if ci is not None},
        }
    except Exception as exc:
        logger.warning("Galaxy map data fetch failed: %s", exc)
        return None


# ── Rendering (pure: plain structures in, PNG bytes out) ────────────────────

def render_map_png(data: dict) -> bytes:
    """Draw the galaxy in the webapp overview style and return PNG bytes."""
    from game.galaxy_layout import _hash01, node_positions

    nodes = data["nodes"]
    planets = data["planets"]
    owner_of = {node_id: owner for node_id, owner, _cap in planets if owner is not None}
    planet_node_ids = {node_id for node_id, _o, _c in planets}
    owner_colors = data.get("owner_colors", {})

    def pcolor(owner_id):
        return _player_color(owner_id, owner_colors.get(owner_id))

    W = _SIZE * _SS
    img = Image.new("RGB", (W, W), _hex(_BG)[:3])
    draw = ImageDraw.Draw(img, "RGBA")

    # Faint deterministic starfield, same screen-space hash as the web map.
    for i in range(160):
        sx, sy = _hash01(i * 2 + 1) * W, _hash01(i * 2 + 7) * W
        r = (1.3 if _hash01(i * 2 + 13) < 0.18 else 0.7) * _SS
        draw.ellipse((sx - r, sy - r, sx + r, sy + r), fill=_hex(_TEXT_MUTED, 41))

    positions = node_positions([nid for nid, _t in nodes])
    if not positions:
        return _png_bytes(img)

    # Uniform projection (one units-to-pixels factor for both axes, like the
    # web's _projFactor) with the disk centered in the frame.
    xs = [p[0] for p in positions.values()]
    ys = [p[1] for p in positions.values()]
    min_x, max_x, min_y, max_y = min(xs), max(xs), min(ys), max(ys)
    pad = 42 * _SS
    span = max(max_x - min_x, max_y - min_y) or 1.0
    u = (W - pad * 2) / span
    off_x = (W - (max_x - min_x) * u) / 2
    off_y = (W - (max_y - min_y) * u) / 2

    def project(node_id):
        gx, gy = positions[node_id]
        return off_x + (gx - min_x) * u, off_y + (gy - min_y) * u

    # Edges, overview style: unowned/mixed links faint white; links with both
    # endpoints owned by the same player in that player's color on top.
    owned_edges = []
    for a, b in data["edges"]:
        if a not in positions or b not in positions:
            continue
        owner_a, owner_b = owner_of.get(a), owner_of.get(b)
        if owner_a is not None and owner_a == owner_b:
            owned_edges.append((a, b, owner_a))
            continue
        draw.line((*project(a), *project(b)), fill=_hex(_GAIA_COLOR, 18), width=_SS)
    for a, b, owner in owned_edges:
        draw.line((*project(a), *project(b)),
                  fill=_hex(pcolor(owner), 115), width=_SS + 1)

    # Non-planet nodes (and hidden planets' anchors stay edge-only, like the web).
    for node_id, node_type in nodes:
        if node_type == "planet" or node_id not in positions:
            continue
        px, py = project(node_id)
        r = 2.5 * _SS
        draw.ellipse((px - r, py - r, px + r, py + r), fill=_hex(_TEXT_MUTED, 115))

    # Planet dots: owner color (chosen or rotation), neutral white for unclaimed; capitals slightly
    # larger with a bright ring (the static stand-in for the web's bold label).
    for node_id, owner, is_capital in planets:
        if node_id not in positions:
            continue
        px, py = project(node_id)
        color = _GAIA_COLOR if owner is None else pcolor(owner)
        r = (5.5 if is_capital else 4.0) * _SS
        draw.ellipse((px - r, py - r, px + r, py + r), fill=_hex(color))
        if is_capital:
            draw.ellipse((px - r - _SS, py - r - _SS, px + r + _SS, py + r + _SS),
                         outline=_hex(_TEXT_BRIGHT, 200), width=_SS)

    _draw_legend(draw, data)
    img = img.resize((_SIZE, _SIZE), Image.LANCZOS)
    return _png_bytes(img)


def _draw_legend(draw: ImageDraw.ImageDraw, data: dict) -> None:
    """Top-left legend: color swatch, owner name, owned-planet count. A static
    image has no tap-to-inspect, so the legend stands in for the web's UI."""
    planets = data["planets"]
    owner_colors = data.get("owner_colors", {})
    counts: dict = {}
    neutral = 0
    for _node, owner, _cap in planets:
        if owner is None:
            neutral += 1
        else:
            counts[owner] = counts.get(owner, 0) + 1

    # Hostile NPC players (negative ids) are listed separately at the bottom under their own
    # name, in their own palette color; real commanders (positive ids) are ranked above by planet count.
    npc_counts = {o: c for o, c in counts.items() if o < 0}
    player_counts = {o: c for o, c in counts.items() if o >= 0}

    entries = []  # (color, label, count)
    ranked = sorted(player_counts.items(), key=lambda kv: kv[1], reverse=True)
    max_players = 14
    for owner, count in ranked[:max_players]:
        label = data["owner_names"].get(owner, f"Comandante {owner}")
        entries.append((_player_color(owner, owner_colors.get(owner)), label, count))
    if len(ranked) > max_players:
        others = sum(c for _o, c in ranked[max_players:])
        entries.append((_TEXT_MUTED, f"...altri {len(ranked) - max_players}", others))
    for owner, count in sorted(npc_counts.items(), key=lambda kv: kv[1], reverse=True):
        entries.append((_player_color(owner, owner_colors.get(owner)), data["owner_names"].get(owner, f"Fazione {owner}"), count))
    if neutral:
        entries.append((_GAIA_COLOR, "Liberi", neutral))
    if not entries:
        return

    title_font = _font(15 * _SS)
    entry_font = _font(13 * _SS)
    line_h = 19 * _SS
    pad = 10 * _SS
    swatch = 11 * _SS
    rows = [f"{label} — {count}" for _c, label, count in entries]
    text_w = max(
        draw.textlength("Mappa galassia", font=title_font),
        max(draw.textlength(r, font=entry_font) for r in rows) + swatch + 6 * _SS,
    )
    box_w = text_w + pad * 2
    box_h = pad * 2 + line_h * (len(entries) + 1)
    x0, y0 = 14 * _SS, 14 * _SS
    draw.rounded_rectangle((x0, y0, x0 + box_w, y0 + box_h), radius=4 * _SS,
                           fill=_hex(_PANEL, 217), outline=_hex(_TEXT_MUTED, 90), width=_SS)
    draw.text((x0 + pad, y0 + pad), "Mappa galassia", font=title_font, fill=_hex(_TEXT_BRIGHT))
    y = y0 + pad + line_h
    for color, label, count in entries:
        sy = y + (line_h - swatch) / 2 - _SS
        draw.ellipse((x0 + pad, sy, x0 + pad + swatch, sy + swatch), fill=_hex(color))
        draw.text((x0 + pad + swatch + 6 * _SS, y), f"{label} — {count}",
                  font=entry_font, fill=_hex(_TEXT_BRIGHT, 230))
        y += line_h


def _png_bytes(img: Image.Image) -> bytes:
    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


def build_caption(data: dict) -> str:
    """Italian player-facing caption summarizing the snapshot."""
    planets = data["planets"]
    total = len(planets)
    # Hostile NPC players live in the negative id space; real commanders keep positive ids.
    npc = sum(1 for _n, o, _c in planets if o is not None and o < 0)
    neutral = sum(1 for _n, o, _c in planets if o is None)
    conquered = total - npc - neutral
    commanders = len({o for _n, o, _c in planets if o is not None and o >= 0})
    return (f"🗺 La galassia adesso — {total} pianeti: {conquered} conquistati da "
            f"{commanders} comandanti, {npc} di fazioni ostili, {neutral} liberi.")


# ── Telegram I/O ─────────────────────────────────────────────────────────────

def _send_photo(chat_id, png: bytes, caption: str) -> None:
    """sendPhoto with a hand-built multipart/form-data body (stdlib only)."""
    boundary = f"----ballgame-{uuid.uuid4().hex}"
    fields = {"chat_id": str(chat_id), "caption": caption}
    body = io.BytesIO()
    for name, value in fields.items():
        body.write(f"--{boundary}\r\nContent-Disposition: form-data; "
                   f"name=\"{name}\"\r\n\r\n{value}\r\n".encode("utf-8"))
    body.write(f"--{boundary}\r\nContent-Disposition: form-data; name=\"photo\"; "
               f"filename=\"mappa.png\"\r\nContent-Type: image/png\r\n\r\n".encode("utf-8"))
    body.write(png)
    body.write(f"\r\n--{boundary}--\r\n".encode("utf-8"))

    url = f"https://api.telegram.org/bot{TELEGRAM_BOT_TOKEN}/sendPhoto"
    req = urllib.request.Request(
        url, data=body.getvalue(), method="POST",
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
    )
    try:
        with urllib.request.urlopen(req, timeout=_API_TIMEOUT_SECONDS) as resp:
            resp.read()
        logger.info("Galaxy map sent to chat %s", chat_id)
    except urllib.error.HTTPError as exc:
        body_text = exc.read().decode("utf-8", "replace")[:200]
        logger.warning("Galaxy map sendPhoto failed: HTTP %s %s", exc.code, body_text)
    except Exception as exc:
        logger.warning("Galaxy map sendPhoto error: %s", exc)


def _send_text(chat_id, text: str) -> None:
    import urllib.parse

    url = f"https://api.telegram.org/bot{TELEGRAM_BOT_TOKEN}/sendMessage"
    data = urllib.parse.urlencode({"chat_id": chat_id, "text": text}).encode()
    try:
        req = urllib.request.Request(url, data=data, method="POST")
        with urllib.request.urlopen(req, timeout=_API_TIMEOUT_SECONDS) as resp:
            resp.read()
    except Exception as exc:
        logger.warning("Galaxy map fallback message error: %s", exc)


def _render_and_send(chat_id) -> None:
    started = time.monotonic()
    data = _fetch_map_data()
    if not data or not data["nodes"]:
        _send_text(chat_id, "La mappa non è disponibile al momento, riprova più tardi.")
        return
    try:
        png = render_map_png(data)
    except Exception:
        logger.exception("Galaxy map render failed")
        _send_text(chat_id, "La mappa non è disponibile al momento, riprova più tardi.")
        return
    _send_photo(chat_id, png, build_caption(data))
    logger.info("Galaxy map rendered in %.1fs (%d nodes, %d bytes)",
                time.monotonic() - started, len(data["nodes"]), len(png))


def dispatch_map(chat_id) -> None:
    """Fire-and-forget: render the current galaxy and post it to the chat."""
    if not TELEGRAM_BOT_TOKEN or chat_id is None:
        return
    threading.Thread(target=_render_and_send, args=(chat_id,), daemon=True).start()
