"""Telegram-only "King of @TheConquister37" minigame.

A self-contained, interactive minigame that lives alongside the public announcer
but is fully decoupled from the game: no DB, no Player, no economy. Players seize
the throne by writing the trigger phrase in the group; whoever gets dethroned
banks one "palla" (point) per second they reigned. The throne state and the
leaderboard are persisted to a small JSON text file.

Inbound messages are read via long-polling (getUpdates) in a background daemon
thread, in the same fire-and-forget spirit as the announcer. The poller runs only
when TELEGRAM_CONQUISTER_ENABLED is set and a bot token is configured, and it
requires the bot's privacy mode to be OFF (via @BotFather) so it can read normal
group messages.

NOTE: the bot's replies below are intentionally written in Italian — like the
announcer, this is player-facing Telegram text (see CLAUDE.md). Keep code and
comments in English.
"""
import json
import logging
import os
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

logger = logging.getLogger(__name__)

TELEGRAM_BOT_TOKEN = os.getenv("TELEGRAM_BOT_TOKEN", "")
CONQUISTER_ENABLED = os.getenv("TELEGRAM_CONQUISTER_ENABLED", "").strip() not in ("", "0", "false", "False")
CONQUISTER_FILE = os.getenv("TELEGRAM_CONQUISTER_FILE", "conquister.json")
# The "place" and trigger phrase are overridable so the group handle can change
# without touching code; defaults reproduce the original bot exactly.
PLACE = os.getenv("TELEGRAM_CONQUISTER_PLACE", "@TheConquister37")
TRIGGER = os.getenv("TELEGRAM_CONQUISTER_TRIGGER", f"We {PLACE}")

_POLL_TIMEOUT_SECONDS = 30

_state_lock = threading.Lock()
_stop = threading.Event()


# --- State persistence (decoupled JSON text file) ---

def _empty_state() -> dict:
    return {"current": None, "scores": {}}


def load_state() -> dict:
    try:
        with open(CONQUISTER_FILE, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        if not isinstance(data, dict):
            return _empty_state()
        data.setdefault("current", None)
        data.setdefault("scores", {})
        return data
    except FileNotFoundError:
        return _empty_state()
    except Exception as exc:
        logger.warning("Conquister state load failed (%s); starting fresh", exc)
        return _empty_state()


def save_state(state: dict) -> None:
    tmp = f"{CONQUISTER_FILE}.tmp"
    try:
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(state, fh, ensure_ascii=False, indent=2)
        os.replace(tmp, CONQUISTER_FILE)
    except Exception as exc:
        logger.warning("Conquister state save failed: %s", exc)


# --- Minigame logic (pure; mutates the passed-in state dict) ---

def handle_claim(state: dict, user_id, username: str, now: int) -> str:
    """Apply a throne claim and return the reply text.

    The dethroned holder banks one point per second they reigned; the new claimer
    only takes the seat (they earn when they are kicked later).
    """
    current = state.get("current")
    if current and current.get("username") == username:
        return f"{username} sei già in {PLACE}!"

    lines = []
    if current and current.get("username"):
        last_user = current["username"]
        lines.append(f"{username} hai cacciato @{last_user} da {PLACE}.")
        balls = max(0, now - int(current.get("since", now)))
        state["scores"][last_user] = int(state["scores"].get(last_user, 0)) + balls
        lines.append(f"{last_user} hai guadagnato {balls} palle!")

    lines.append(f"{username} sei entrato in {PLACE}!")
    state["current"] = {"user_id": user_id, "username": username, "since": now}
    return "\n".join(lines)


def format_leaderboard(state: dict, top: int = 10) -> str:
    scores = state.get("scores", {})
    if not scores:
        return f'Classifica vuota. Scrivi "{TRIGGER}" per conquistare il trono!'
    ranked = sorted(scores.items(), key=lambda kv: kv[1], reverse=True)[:top]
    lines = [f"🏆 Classifica {PLACE}:"]
    for rank, (user, balls) in enumerate(ranked, 1):
        lines.append(f"{rank}. {user} — {balls} palle")
    current = state.get("current")
    if current and current.get("username"):
        lines.append(f"\n👑 Sul trono ora: {current['username']}")
    return "\n".join(lines)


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


def _send_message(chat_id, text: str) -> None:
    if chat_id is None:
        return
    _api("sendMessage", {"chat_id": chat_id, "text": text, "disable_web_page_preview": "true"}, _POLL_TIMEOUT_SECONDS)


def _get_updates(offset, timeout: int) -> list:
    params = {"timeout": timeout, "allowed_updates": json.dumps(["message"])}
    if offset is not None:
        params["offset"] = offset
    result = _api("getUpdates", params, timeout + 10)
    if result and result.get("ok"):
        return result.get("result", [])
    return []


# --- Message routing ---

def _process_message(message: dict) -> None:
    text = (message.get("text") or "").strip()
    if not text:
        return
    chat_id = message.get("chat", {}).get("id")
    sender = message.get("from", {})
    user_id = sender.get("id")
    username = sender.get("username")

    # Strip a "@botname" suffix so commands work both in DMs and groups.
    command = text.split()[0].split("@", 1)[0].lower()

    if text == TRIGGER:
        if not username:
            _send_message(chat_id, f"Imposta uno username Telegram per giocare a {PLACE}.")
            return
        with _state_lock:
            state = load_state()
            reply = handle_claim(state, user_id, username, int(time.time()))
            save_state(state)
        _send_message(chat_id, reply)
    elif command == "/classifica":
        with _state_lock:
            state = load_state()
        _send_message(chat_id, format_leaderboard(state))


# --- Background poller ---

def _poll_loop() -> None:
    logger.info("Conquister poller started (trigger=%r, file=%r)", TRIGGER, CONQUISTER_FILE)
    # Drain any backlog first so a stale claim is not replayed with wrong timing
    # after a restart; only messages arriving from now on count.
    offset = None
    backlog = _get_updates(offset=None, timeout=0)
    if backlog:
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
                logger.exception("Conquister update handling failed")
    logger.info("Conquister poller stopped")


def start() -> None:
    """Start the minigame poller in a daemon thread when enabled and configured."""
    if not CONQUISTER_ENABLED:
        return
    if not TELEGRAM_BOT_TOKEN:
        logger.warning("TELEGRAM_CONQUISTER_ENABLED is set but TELEGRAM_BOT_TOKEN is missing; poller not started")
        return
    _stop.clear()
    threading.Thread(target=_poll_loop, name="conquister-poller", daemon=True).start()


def stop() -> None:
    _stop.set()
