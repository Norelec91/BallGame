"""Telegram group bot for TheConquister37: the "We @TheConquister37" trigger and account linking.

Writing the trigger phrase in the group takes the game's TheConquister37 throne for the game account
linked to the sender (api/services/conquister_planet_service.claim_from_chat). "/link <game username>"
asks to link the sender to that account, which the player confirms in the game
(api/services/chat_link_service.py); "/start" explains how. "/addquote", "/quotes" and "/delquote" manage
the announcer's quotes (api/services/quote_service.py); "/say <testo>", from TELEGRAM_OWNER_IDS in a
private chat, is said by the bot in the group and the IRC channel. Nothing else is answered. Messages from
bots (the TeleIRC bridge) are ignored: the IRC side handles IRC lines itself
(api/services/irc_announce_service.py).

Inbound messages are read by long-polling getUpdates in one daemon thread, started from the api/main.py
lifespan when TELEGRAM_CONQUISTER_ENABLED is set (or the planet-chat bridge is configured: both share this
single getUpdates consumer). It requires the bot's privacy mode OFF so it can read normal group messages.

NOTE: the bot's replies are intentionally written in Italian — like the announcer, this is player-facing
Telegram text (see CLAUDE.md). Keep code and comments in English.
"""
import json
import logging
import os
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

logger = logging.getLogger(__name__)

TELEGRAM_BOT_TOKEN = os.getenv("TELEGRAM_BOT_TOKEN", "")
CONQUISTER_ENABLED = os.getenv("TELEGRAM_CONQUISTER_ENABLED", "").strip() not in ("", "0", "false", "False")
# The "place" and trigger phrase are overridable so the group handle can change without touching code;
# defaults reproduce the original bot exactly. The IRC side uses the same TRIGGER.
PLACE = os.getenv("TELEGRAM_CONQUISTER_PLACE", "@TheConquister37")
TRIGGER = os.getenv("TELEGRAM_CONQUISTER_TRIGGER", f"We {PLACE}")
# Telegram user ids allowed to speak as the bot with "/say <testo>" in a private chat with it.
OWNER_IDS = {int(p) for p in re.split(r"[\s,]+", os.getenv("TELEGRAM_OWNER_IDS", "")) if p.lstrip("-").isdigit()}

# Long-poll length, also the timeout for outbound sends. The network path to Telegram
# sporadically black-holes connections, so the window is kept short: a dead poll costs at
# most ~10s of deafness (HTTP timeout adds +4 in _get_updates) at ~10 requests/minute.
_POLL_TIMEOUT_SECONDS = 6

_stop = threading.Event()


# --- Telegram I/O (self-contained, stdlib only) ---

def _api(method: str, params: dict, timeout: int) -> dict | None:
    url = f"https://api.telegram.org/bot{TELEGRAM_BOT_TOKEN}/{method}"
    data = urllib.parse.urlencode(params).encode()
    try:
        req = urllib.request.Request(url, data=data, method="POST")
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", "replace")[:200]
        logger.warning("Conquister %s failed: HTTP %s %s", method, exc.code, body)
    except Exception as exc:
        logger.warning("Conquister %s error: %s", method, exc)
    return None


_bot_username: str | None = None


def bot_username() -> str | None:
    """The bot's @username (for the web app's t.me link), fetched once with getMe; None if unknown."""
    global _bot_username
    if _bot_username is None and TELEGRAM_BOT_TOKEN:
        result = _api("getMe", {}, 10)
        if result and result.get("ok"):
            _bot_username = result["result"].get("username")
    return _bot_username


def _send_message(chat_id, text: str) -> None:
    """Fire-and-forget reply in a daemon thread (announcer-style): a send hung on a
    dead connection must never block the read loop, whose only job is to keep
    polling. Replies in a burst may land slightly out of order; each one names its
    addressee, so that is harmless."""
    if chat_id is None:
        return
    params = {"chat_id": chat_id, "text": text, "disable_web_page_preview": "true"}
    threading.Thread(
        target=_api, args=("sendMessage", params, _POLL_TIMEOUT_SECONDS),
        name="conquister-send", daemon=True,
    ).start()


def _get_updates(offset, timeout: int) -> list:
    params = {"timeout": timeout, "allowed_updates": json.dumps(["message"])}
    if offset is not None:
        params["offset"] = offset
    result = _api("getUpdates", params, timeout + 4)
    if result and result.get("ok"):
        return result.get("result", [])
    return []


# --- Message routing ---

def _process_message(message: dict) -> None:
    # Route messages from the chat-bridge group to the planet-chat bridge (this is the single getUpdates
    # consumer, so the bridge piggybacks on it rather than starting a second poller).
    from api.services import telegram_chat_bridge_service
    if telegram_chat_bridge_service.maybe_handle(message):
        return
    if not CONQUISTER_ENABLED:
        return  # poller may be running only for the chat bridge
    text = (message.get("text") or "").strip()
    sender = message.get("from", {})
    if not text or sender.get("is_bot"):
        return   # e.g. the TeleIRC bridge relaying IRC lines: the IRC side handles those itself
    chat = message.get("chat", {})
    chat_id = chat.get("id")
    from api.services import chat_link_service

    if text == TRIGGER:
        reply = chat_link_service.claim_by_telegram(sender.get("id"))
        if reply:
            _send_message(chat_id, reply)
        return
    # Strip a "@botname" suffix so commands work both in DMs and groups.
    command = text.split()[0].split("@", 1)[0].lower()
    parts = text.split(None, 1)
    if command in ("/start", "/link"):
        logger.info("Telegram %s from a %s chat", command, chat.get("type"))
        if command == "/start" or len(parts) < 2:
            _send_message(chat_id, chat_link_service.HOWTO_TELEGRAM)
            return
        _send_message(chat_id, chat_link_service.request_telegram_now(parts[1].strip(), sender.get("id"),
                                                                      sender.get("username")))
        return
    if command == "/say":
        # The owner speaks as the bot: only in a private chat with it, only from TELEGRAM_OWNER_IDS.
        if chat.get("type") != "private" or sender.get("id") not in OWNER_IDS:
            logger.info("Telegram /say refused: %s chat, sender %s, %d owner id(s) configured",
                        chat.get("type"), sender.get("id"), len(OWNER_IDS))
            return
        if len(parts) < 2 or not parts[1].strip():
            _send_message(chat_id, "Uso: /say <testo>: lo ripeto nel gruppo e sul canale IRC.")
            return
        from api.services.telegram_announce_service import say_as_bot
        say_as_bot(parts[1].strip())
        logger.info("Telegram /say from the owner")
        _send_message(chat_id, "Fatto: mandato nel gruppo e sul canale IRC.")
        return
    if command in ("/addquote", "/quotes", "/delquote"):
        from api.services import quote_service
        sender_id = sender.get("id")
        reply = quote_service.run_command(
            command[1:],
            parts[1] if len(parts) > 1 else "",
            player_lookup=lambda db: chat_link_service.player_for_telegram(db, sender_id),
            admin=quote_service.is_telegram_admin(sender_id),
            prefix="/",
            how_to_link="scrivimi /link <nome utente del gioco>",
        )
        if reply:
            _send_message(chat_id, reply)


# --- Background poller ---

def _poll_loop() -> None:
    logger.info("Telegram poller started (trigger=%r)", TRIGGER)
    # Drain the whole backlog first (getUpdates returns at most 100 at a time) so a stale trigger is
    # not replayed after a restart; only messages arriving from now on count.
    offset = None
    while not _stop.is_set():
        backlog = _get_updates(offset=offset, timeout=0)
        if not backlog:
            break
        offset = backlog[-1]["update_id"] + 1
    while not _stop.is_set():
        updates = _get_updates(offset=offset, timeout=_POLL_TIMEOUT_SECONDS)
        for update in updates:
            offset = update["update_id"] + 1
            try:
                message = update.get("message")
                if message:
                    _process_message(message)
            except Exception:
                logger.exception("Telegram update handling failed")
    logger.info("Telegram poller stopped")


def start() -> None:
    """Start the single Telegram getUpdates poller in a daemon thread. Runs when the TheConquister37 bot is
    enabled OR the planet-chat Telegram bridge is configured — both share this one poller (two getUpdates
    consumers on the same bot token would conflict)."""
    from api.services import telegram_chat_bridge_service
    if not CONQUISTER_ENABLED and not telegram_chat_bridge_service.is_enabled():
        return
    if not TELEGRAM_BOT_TOKEN:
        logger.warning("Telegram poller requested but TELEGRAM_BOT_TOKEN is missing; poller not started")
        return
    _stop.clear()
    threading.Thread(target=_poll_loop, name="telegram-poller", daemon=True).start()


def stop() -> None:
    _stop.set()
