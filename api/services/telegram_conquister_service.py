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

Banked balls can be spent with /addquote to add a flavor quote to the announcer
pool (the one economy-like touchpoint, still game-DB-free); /quotes lists the pool
and /delquote (owner only) removes from it. /mappa posts a PNG snapshot of the
galaxy map, rendered by telegram_map_service — that service owns the DB access,
so this poller itself stays DB-free.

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

from api.services import telegram_announce_service

logger = logging.getLogger(__name__)

TELEGRAM_BOT_TOKEN = os.getenv("TELEGRAM_BOT_TOKEN", "")
CONQUISTER_ENABLED = os.getenv("TELEGRAM_CONQUISTER_ENABLED", "").strip() not in ("", "0", "false", "False")
CONQUISTER_FILE = os.getenv("TELEGRAM_CONQUISTER_FILE", "conquister.json")
# The "place" and trigger phrase are overridable so the group handle can change
# without touching code; defaults reproduce the original bot exactly.
PLACE = os.getenv("TELEGRAM_CONQUISTER_PLACE", "@TheConquister37")
TRIGGER = os.getenv("TELEGRAM_CONQUISTER_TRIGGER", f"We {PLACE}")
# Only the owner may delete flavor quotes with /delquote (unset = nobody).
OWNER_ID = int(os.getenv("TELEGRAM_CONQUISTER_OWNER_ID") or 0)
# Adding a flavor quote with /addquote costs this many banked balls.
QUOTE_COST = 1000

# Long-poll length, also the timeout for outbound sends. The network path to Telegram
# sporadically black-holes connections (measured via the read-latency probe: ~10% of
# poll cycles die and queued messages wait out the whole window), so the window is
# kept short: a dead poll costs at most ~10s of deafness (HTTP timeout adds +4 in
# _get_updates) at a trivial ~10 requests/minute.
_POLL_TIMEOUT_SECONDS = 6
_QUOTES_PAGE_SIZE = 30

# /mappa renders the galaxy and queries the DB on every call, so each chat gets
# one map per cooldown window. Only touched by the single poller thread.
_MAP_COOLDOWN_SECONDS = 60
_map_last_sent: dict = {}

_state_lock = threading.Lock()
_stop = threading.Event()


# --- State persistence (decoupled JSON text file) ---

def _empty_state() -> dict:
    return {"current": None, "scores": {}, "quotes_added": {}}


def load_state() -> dict:
    try:
        with open(CONQUISTER_FILE, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        if not isinstance(data, dict):
            return _empty_state()
        data.setdefault("current", None)
        data.setdefault("scores", {})
        data.setdefault("quotes_added", {})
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
        lines.append(f"{last_user} hai guadagnato {balls} palle {PLACE}!")

    lines.append(f"{username} sei entrato in {PLACE}!")
    state["current"] = {"user_id": user_id, "username": username, "since": now}
    return "\n".join(lines)


def format_leaderboard(state: dict, top: int = 10) -> str:
    scores = state.get("scores", {})
    if not scores:
        return f'Classifica vuota. Scrivi "{TRIGGER}" per conquistare il trono!'
    quotes_added = state.get("quotes_added", {})
    ranked = sorted(scores.items(), key=lambda kv: kv[1], reverse=True)[:top]
    lines = [f"🏆 Classifica {PLACE}:"]
    for rank, (user, balls) in enumerate(ranked, 1):
        line = f"{rank}. {user} — {balls} palle {PLACE}"
        added = int(quotes_added.get(user, 0))
        if added:
            line += f" — 📜 {added} quote"
        lines.append(line)
    current = state.get("current")
    if current and current.get("username"):
        lines.append(f"\n👑 Sul trono ora: {current['username']}")
    return "\n".join(lines)


def handle_addquote(state: dict, username: str, quote: str) -> str:
    """Spend QUOTE_COST banked balls to add a flavor quote to the announcer pool.

    Mutates the state (score and per-user added-quote counter) only when the
    quote is actually persisted; a duplicate or a failed save costs nothing.
    """
    balls = int(state["scores"].get(username, 0))
    if balls < QUOTE_COST:
        return f"{username} ti servono {QUOTE_COST} palle {PLACE} per aggiungere un quote (ne hai {balls})."
    if not telegram_announce_service.add_quote(quote):
        return "Quote già presente o non salvabile: nessun addebito."
    state["scores"][username] = balls - QUOTE_COST
    quotes_added = state.setdefault("quotes_added", {})
    quotes_added[username] = int(quotes_added.get(username, 0)) + 1
    # Echo the added quote below the confirmation, announcer-style (blank line between).
    return f"{username} hai speso {QUOTE_COST} palle {PLACE} e aggiunto il quote alla collezione!\n\n{quote}"


def format_quotes_page(quotes: list, page: int) -> str:
    """One page of numbered quotes; the numbers are the /delquote indices."""
    if not quotes:
        return "Nessun quote in collezione."
    pages = (len(quotes) + _QUOTES_PAGE_SIZE - 1) // _QUOTES_PAGE_SIZE
    page = min(max(1, page), pages)
    start = (page - 1) * _QUOTES_PAGE_SIZE
    chunk = quotes[start:start + _QUOTES_PAGE_SIZE]
    lines = [f"📜 Quotes {start + 1}-{start + len(chunk)} di {len(quotes)} (pagina {page}/{pages}):"]
    for index, quote in enumerate(chunk, start + 1):
        # Keep each line short so a page always fits in one Telegram message.
        lines.append(f"{index}. {quote if len(quote) <= 80 else quote[:77] + '…'}")
    if pages > 1:
        lines.append("\nUsa /quotes <pagina> per le altre pagine.")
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
        return  # poller may be running only for the chat bridge — don't run the minigame
    text = (message.get("text") or "").strip()
    if not text:
        return
    chat_id = message.get("chat", {}).get("id")
    sender = message.get("from", {})
    user_id = sender.get("id")
    username = sender.get("username")

    # Strip a "@botname" suffix so commands work both in DMs and groups.
    command = text.split()[0].split("@", 1)[0].lower()

    # The argument is everything after the command word (newlines included).
    parts = text.split(None, 1)
    argument = parts[1].strip() if len(parts) > 1 else ""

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
    elif command == "/addquote":
        if not username:
            _send_message(chat_id, f"Imposta uno username Telegram per giocare a {PLACE}.")
            return
        if not argument:
            _send_message(chat_id, f"Uso: /addquote <testo>. Costa {QUOTE_COST} palle {PLACE}.")
            return
        with _state_lock:
            state = load_state()
            reply = handle_addquote(state, username, argument)
            save_state(state)
        _send_message(chat_id, reply)
    elif command == "/quotes":
        page = int(argument) if argument.isdigit() else 1
        _send_message(chat_id, format_quotes_page(telegram_announce_service.list_quotes(), page))
    elif command == "/mappa":
        # The map service owns the DB access and the rendering; imported lazily
        # so this module stays import-light and game-DB-free.
        from api.services import telegram_map_service

        now = time.time()
        if now - _map_last_sent.get(chat_id, 0.0) < _MAP_COOLDOWN_SECONDS:
            _send_message(chat_id, "Mappa già inviata da poco, riprova tra qualche istante.")
            return
        _map_last_sent[chat_id] = now
        telegram_map_service.dispatch_map(chat_id)
    elif command == "/delquote":
        if user_id != OWNER_ID:
            _send_message(chat_id, "Solo il proprietario può eliminare i quote.")
            return
        if not argument:
            _send_message(chat_id, "Uso: /delquote <numero da /quotes | testo esatto>.")
            return
        removed = telegram_announce_service.remove_quote(argument)
        if removed is None:
            _send_message(chat_id, "Quote non trovato.")
        else:
            _send_message(chat_id, f"Quote eliminato: {removed}")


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
                    # Read-side latency probe: Telegram stamps each message with its
                    # receive time, so the age at processing tells where slowness
                    # lives — spiky 0..20s ages mean dropped long-polls, constant
                    # high ages mean a competing consumer or slow connects, low
                    # ages mean the delay is on the reply side instead.
                    if message.get("date"):
                        logger.info("Conquister read latency %.1fs (update_id=%s)",
                                    max(0.0, time.time() - message["date"]), update["update_id"])
                    _process_message(message)
            except Exception:
                logger.exception("Conquister update handling failed")
    logger.info("Conquister poller stopped")


def start() -> None:
    """Start the single Telegram getUpdates poller in a daemon thread. Runs when the conquister minigame is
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
