"""Two-way bridge between one sanctuary's planet-chat and a Telegram group.

Reuses the existing bot (TELEGRAM_BOT_TOKEN). Outbound: planet-chat messages of the bridged sanctuary are
posted to the group as ``username:\\n<text>``. Inbound: group messages (non-command, non-bot) are stored as
external planet-chat messages and pushed live to players present at the bridged sanctuary.

There must remain exactly ONE Telegram getUpdates consumer, so inbound is driven by the existing conquister
poller (it calls maybe_handle); this module never starts its own poll loop. Fire-and-forget and DB access are
self-contained here (a short-lived session), mirroring telegram_map_service; nothing raises into callers.
"""
import logging
import os
import threading
import urllib.error
import urllib.parse
import urllib.request

logger = logging.getLogger(__name__)

TELEGRAM_BOT_TOKEN = os.getenv("TELEGRAM_BOT_TOKEN", "")
# The target group (defaults to the configured community group; override via env). The bridged sanctuary's
# space-node id is optional: if unset, the sole sanctuary planet is used.
CHAT_BRIDGE_GROUP_ID = os.getenv("TELEGRAM_CHAT_BRIDGE_GROUP_ID", "").strip()
_CHAT_BRIDGE_NODE_ID_ENV = os.getenv("TELEGRAM_CHAT_BRIDGE_NODE_ID", "").strip()
_API_TIMEOUT_SECONDS = 10
_NAME_MAX = 64


def is_enabled() -> bool:
    return bool(TELEGRAM_BOT_TOKEN and CHAT_BRIDGE_GROUP_ID)


# ── node resolution ───────────────────────────────────────────────────────────
def bridge_node_id(db) -> int | None:
    """The bridged sanctuary's node id: the env value if set, else the unique sanctuary planet's node
    (None when there is no sanctuary or the choice is ambiguous and no env override is set)."""
    if _CHAT_BRIDGE_NODE_ID_ENV:
        try:
            return int(_CHAT_BRIDGE_NODE_ID_ENV)
        except ValueError:
            return None
    from models import Planet
    rows = db.query(Planet.node_id).filter(Planet.is_sanctuary.is_(True)).all()
    return int(rows[0][0]) if len(rows) == 1 else None


def is_bridge_node(db, node_id) -> bool:
    return is_enabled() and node_id is not None and bridge_node_id(db) == node_id


# ── outbound (webapp → Telegram) ──────────────────────────────────────────────
def _send(chat_id: str, text: str) -> None:
    url = f"https://api.telegram.org/bot{TELEGRAM_BOT_TOKEN}/sendMessage"
    data = urllib.parse.urlencode({"chat_id": chat_id, "text": text, "disable_web_page_preview": "true"}).encode()
    try:
        req = urllib.request.Request(url, data=data, method="POST")
        with urllib.request.urlopen(req, timeout=_API_TIMEOUT_SECONDS) as resp:
            resp.read()
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", "replace")[:200]
        logger.warning("Chat bridge send failed: HTTP %s %s", exc.code, body)
    except Exception as exc:
        logger.warning("Chat bridge send error: %s", exc)


def forward_to_group(username: str, text: str) -> None:
    """Post a planet-chat message to the bridged Telegram group, as ``username:\\n<text>``. Fire-and-forget."""
    if not is_enabled():
        return
    threading.Thread(
        target=_send, args=(CHAT_BRIDGE_GROUP_ID, f"{username}:\n{text}"),
        name="chat-bridge-send", daemon=True,
    ).start()


# ── inbound (Telegram → webapp), driven by the conquister poller ──────────────
def maybe_handle(message: dict) -> bool:
    """If `message` is from the bridged group, handle it and return True; else return False (let the
    conquister logic handle it). Never raises."""
    if not is_enabled():
        return False
    chat_id = (message.get("chat") or {}).get("id")
    if chat_id is None or str(chat_id) != CHAT_BRIDGE_GROUP_ID:
        return False
    try:
        _handle_incoming(message)
    except Exception:
        logger.exception("Chat bridge inbound handling failed")
    return True


def _handle_incoming(message: dict) -> None:
    frm = message.get("from") or {}
    if frm.get("is_bot"):
        return  # never echo the bot's own relayed posts back into the game
    text = (message.get("text") or "").strip()
    if not text or text.startswith("/"):
        return  # ignore empty messages and bot commands
    name = (("@" + frm["username"]) if frm.get("username") else (frm.get("first_name") or "Telegram"))[:_NAME_MAX]

    from database import get_db
    from models import Ship
    from repositories.chat import add_external_planet_chat_message
    from api.schemas.chat import PlanetChatMessageResponse
    from api import sse_bus

    payload = None
    owner_ids: list[int] = []
    with get_db() as db:
        node_id = bridge_node_id(db)
        if node_id is None:
            return
        msg = add_external_planet_chat_message(db, node_id, name, text)
        db.flush()
        payload = PlanetChatMessageResponse.from_msg(msg).model_dump()
        seen: set[int] = set()
        for present in db.query(Ship).filter(
            Ship.current_node_id == node_id,
            Ship.arrival_epoch_seconds == 0,
        ).all():
            if present.owner_id and present.owner_id not in seen:
                seen.add(present.owner_id)
                owner_ids.append(present.owner_id)
    # After commit: deliver live to everyone present at the bridged sanctuary.
    for owner_id in owner_ids:
        sse_bus.publish(owner_id, "planet_chat", payload)
