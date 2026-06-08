"""Public game-event announcements delivered to a Telegram channel.

A one-way outbound feed: notable game events (new commanders, conquests, combat
outcomes) are posted to a single Telegram channel/group. Modeled on the FCM
push_service — fire-and-forget in a daemon thread, a no-op when unconfigured,
and it never raises into the caller.

The game once delivered per-player messages over Telegram directly (see
api/notification_messages.py); this is a separate, public broadcast feed.
"""
import json
import logging
import os
import random
import threading
import urllib.error
import urllib.parse
import urllib.request

logger = logging.getLogger(__name__)

TELEGRAM_BOT_TOKEN = os.getenv("TELEGRAM_BOT_TOKEN", "")
TELEGRAM_ANNOUNCE_CHAT_ID = os.getenv("TELEGRAM_ANNOUNCE_CHAT_ID", "")

_API_TIMEOUT_SECONDS = 10

# A random flavor quote is appended to every announcement. Loaded once from the JSON file next
# to this module (ported from the former bot, intentionally Italian); a missing or empty file
# is a silent no-op.
_QUOTES_FILE = os.path.join(os.path.dirname(__file__), "announcer_quotes.json")
_quotes_cache: list | None = None
_quotes_lock = threading.Lock()


def _load_quotes() -> list:
    global _quotes_cache
    if _quotes_cache is None:
        with _quotes_lock:
            if _quotes_cache is None:
                try:
                    with open(_QUOTES_FILE, encoding="utf-8") as fh:
                        data = json.load(fh)
                    _quotes_cache = [q for q in data if isinstance(q, str) and q.strip()]
                except Exception as exc:
                    logger.warning("Announcer quotes load failed: %s", exc)
                    _quotes_cache = []
    return _quotes_cache


def _with_quote(text: str) -> str:
    """Append a random flavor quote, separated by a blank line. No-op if none are loaded."""
    quotes = _load_quotes()
    if not quotes:
        return text
    return f"{text}\n\n{random.choice(quotes)}"


def is_configured() -> bool:
    """The announcer is active only when both a bot token and a target chat are set."""
    return bool(TELEGRAM_BOT_TOKEN and TELEGRAM_ANNOUNCE_CHAT_ID)


def _do_send(text: str) -> None:
    if not is_configured():
        return
    url = f"https://api.telegram.org/bot{TELEGRAM_BOT_TOKEN}/sendMessage"
    # Plain text (no parse_mode): player-chosen planet and ship names must never be
    # interpreted as Markdown/HTML.
    data = urllib.parse.urlencode({
        "chat_id": TELEGRAM_ANNOUNCE_CHAT_ID,
        "text": text,
        "disable_web_page_preview": "true",
    }).encode()
    try:
        req = urllib.request.Request(url, data=data, method="POST")
        with urllib.request.urlopen(req, timeout=_API_TIMEOUT_SECONDS) as resp:
            resp.read()
        logger.info("Telegram announcement sent")
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", "replace")[:200]
        logger.warning("Telegram announcement failed: HTTP %s %s", exc.code, body)
    except Exception as exc:
        logger.warning("Telegram announcement error: %s", exc)


def dispatch_announcement(text: str) -> None:
    """Fire-and-forget: post a public announcement (with a random quote appended)."""
    if not is_configured():
        return
    t = threading.Thread(target=_do_send, args=(_with_quote(text),), daemon=True)
    t.start()


def announce(db, text: str) -> None:
    """Queue a public announcement to post after the surrounding transaction commits."""
    from api.services.after_commit import enqueue_after_commit

    enqueue_after_commit(db, lambda: dispatch_announcement(text))
