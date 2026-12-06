"""Public game-event announcements delivered to a Telegram channel.

A one-way outbound feed: notable game events (new players, conquests, combat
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
import time
import urllib.error
import urllib.parse
import urllib.request

logger = logging.getLogger(__name__)

TELEGRAM_BOT_TOKEN = os.getenv("TELEGRAM_BOT_TOKEN", "")
TELEGRAM_ANNOUNCE_CHAT_ID = os.getenv("TELEGRAM_ANNOUNCE_CHAT_ID", "")

_API_TIMEOUT_SECONDS = 10
# Pauses between send attempts on a transient failure (so 3 attempts in all).
_RETRY_DELAYS_SECONDS = (2, 5)
# Rate limiting (HTTP 429) is retried after the wait Telegram asks for (`retry_after`, plus a second),
# capped, up to this many attempts; it does not use up the transient-failure budget above.
_RATE_LIMIT_ATTEMPTS = 6
_MAX_RETRY_AFTER_SECONDS = 120
# One send at a time: a burst of announcements goes out in order instead of racing into the limit.
_send_lock = threading.Lock()

# A random flavor quote is appended to every announcement. Loaded from the JSON file next
# to this module (ported from the former bot, intentionally Italian); a missing or empty file
# is a silent no-op. The pool is also editable at runtime by the conquister minigame
# (/addquote and /delquote), so mutations go through add_quote/remove_quote below.
_QUOTES_FILE = os.path.join(os.path.dirname(__file__), "announcer_quotes.json")
_quotes_cache: list | None = None
_quotes_lock = threading.Lock()


def _load_quotes_locked() -> list:
    """Load the quotes cache from disk; the caller must hold _quotes_lock."""
    global _quotes_cache
    if _quotes_cache is None:
        try:
            with open(_QUOTES_FILE, encoding="utf-8") as fh:
                data = json.load(fh)
            _quotes_cache = [q for q in data if isinstance(q, str) and q.strip()]
        except Exception as exc:
            logger.warning("Announcer quotes load failed: %s", exc)
            _quotes_cache = []
    return _quotes_cache


def _load_quotes() -> list:
    if _quotes_cache is None:
        with _quotes_lock:
            return _load_quotes_locked()
    return _quotes_cache


def _save_quotes_locked(quotes: list) -> bool:
    """Persist the quotes file atomically; the caller must hold _quotes_lock."""
    tmp = f"{_QUOTES_FILE}.tmp"
    try:
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(quotes, fh, ensure_ascii=False, indent=1)
        os.replace(tmp, _QUOTES_FILE)
        return True
    except Exception as exc:
        logger.warning("Announcer quotes save failed: %s", exc)
        return False


def add_quote(text: str) -> bool:
    """Append a new flavor quote and persist it. False on a duplicate or a failed save."""
    global _quotes_cache
    text = text.strip()
    if not text:
        return False
    with _quotes_lock:
        quotes = _load_quotes_locked()
        if text in quotes:
            return False
        updated = quotes + [text]
        if not _save_quotes_locked(updated):
            return False
        _quotes_cache = updated
        return True


def remove_quote(selector: str) -> str | None:
    """Remove a quote by 1-based index (as listed by /quotes) or exact text.

    Returns the removed quote, or None when nothing matched or the save failed.
    """
    global _quotes_cache
    selector = selector.strip()
    with _quotes_lock:
        quotes = _load_quotes_locked()
        if selector.isdigit() and 1 <= int(selector) <= len(quotes):
            index = int(selector) - 1
        elif selector in quotes:
            index = quotes.index(selector)
        else:
            return None
        updated = quotes[:index] + quotes[index + 1:]
        if not _save_quotes_locked(updated):
            return None
        _quotes_cache = updated
        return quotes[index]


def list_quotes() -> list:
    """Snapshot of the current quotes in file order (position + 1 = /delquote index)."""
    with _quotes_lock:
        return list(_load_quotes_locked())


def random_quote() -> str | None:
    """One random flavor quote from the pool, or None if none are loaded. Also served
    publicly by GET /api/quote (api/endpoints/quotes.py)."""
    quotes = _load_quotes()
    return random.choice(quotes) if quotes else None


def _with_quote(text: str) -> str:
    """Append a random flavor quote, separated by a blank line. No-op if none are loaded."""
    quote = random_quote()
    return f"{text}\n\n{quote}" if quote else text


def is_configured() -> bool:
    """The announcer is active only when both a bot token and a target chat are set."""
    return bool(TELEGRAM_BOT_TOKEN and TELEGRAM_ANNOUNCE_CHAT_ID)


def _retry_after(body: str) -> int:
    """The wait Telegram asks for on a 429 (`parameters.retry_after`), or a few seconds if absent."""
    try:
        return int(json.loads(body)["parameters"]["retry_after"])
    except Exception:
        return 5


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
    # Transient failures (connection reset, timeout, 5xx) are retried with a short back-off so a
    # single network hiccup does not lose the announcement; a 429 waits as long as Telegram asks;
    # other 4xx are permanent.
    with _send_lock:
        attempt = failures = limited = 0
        while True:
            attempt += 1
            try:
                req = urllib.request.Request(url, data=data, method="POST")
                with urllib.request.urlopen(req, timeout=_API_TIMEOUT_SECONDS) as resp:
                    resp.read()
                logger.info("Telegram announcement sent%s", f" (attempt {attempt})" if attempt > 1 else "")
                return
            except urllib.error.HTTPError as exc:
                body = exc.read().decode("utf-8", "replace")[:200]
                if exc.code == 429:
                    limited += 1
                    if limited >= _RATE_LIMIT_ATTEMPTS:
                        logger.warning("Telegram announcement rate-limited, giving up after %d attempts: %s",
                                       attempt, body)
                        return
                    delay = min(_retry_after(body) + 1, _MAX_RETRY_AFTER_SECONDS)
                    logger.warning("Telegram announcement rate-limited (attempt %d), retrying in %ss",
                                   attempt, delay)
                    time.sleep(delay)
                    continue
                if exc.code < 500:
                    logger.warning("Telegram announcement failed: HTTP %s %s", exc.code, body)
                    return
                error = f"HTTP {exc.code} {body}"
            except Exception as exc:
                error = str(exc)
            if failures >= len(_RETRY_DELAYS_SECONDS):
                logger.warning("Telegram announcement error, giving up after %d attempts: %s", attempt, error)
                return
            delay = _RETRY_DELAYS_SECONDS[failures]
            failures += 1
            logger.warning("Telegram announcement error (attempt %d), retrying in %ss: %s", attempt, delay, error)
            time.sleep(delay)


def dispatch_announcement(text: str) -> None:
    """Fire-and-forget: post a public announcement (with a random quote appended) to Telegram and
    mirror the very same text to the IRC channel (api/services/irc_announce_service.py). Each side
    is a no-op when unconfigured."""
    from api.services import irc_announce_service

    if not is_configured() and not irc_announce_service.is_configured():
        return
    text = _with_quote(text)
    if is_configured():
        threading.Thread(target=_do_send, args=(text,), daemon=True).start()
    irc_announce_service.say(text)


def announce(db, text: str) -> None:
    """Queue a public announcement to post after the surrounding transaction commits."""
    from api.services.after_commit import enqueue_after_commit

    enqueue_after_commit(db, lambda: dispatch_announcement(text))
