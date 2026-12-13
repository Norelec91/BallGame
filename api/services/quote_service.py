"""Flavor quotes: the pool appended to every announcement (telegram_announce_service.random_quote) and
served by GET /api/quote, managed from the chats as in the former NorelecBot.

- "/addquote <testo>" (IRC "!addquote"): any player whose chat account is linked to the game adds a quote,
  paying QUOTE_COST gray balls from a ship hold. @mentions are stripped (nobody is tagged by a quote read
  out months later); a duplicate, or one containing a QUOTE_BANNED piece, is refused without charge.
- "/quotes [pagina]" and "/delquote <numero | testo esatto>": admins only (QUOTE_ADMIN_TELEGRAM_IDS,
  QUOTE_ADMIN_IRC_NICKS), numbered in id order, QUOTES_PAGE_SIZE per page.

Stored in the `quotes` table, seeded once from announcer_quotes.json (the former bot's collection) when
empty. Replies are in Italian, with the old bot's wording.
"""
import json
import logging
import os
import random
import re
import threading
import time
from typing import Optional

from game.constants import QUOTE_COST, SHIP_BALL_COLOR
from models import Player, Quote, Ship
from repositories.inventory import pay_ship_balls, ship_item_qty
from repositories.items import find_or_create_balls_item

logger = logging.getLogger(__name__)

_SEED_FILE = os.path.join(os.path.dirname(__file__), "announcer_quotes.json")
QUOTES_PAGE_SIZE = 30
_SHOWN_CHARS = 80


def _split(value: str) -> list[str]:
    return [p for p in re.split(r"[\s,]+", value or "") if p]


ADMIN_TELEGRAM_IDS = {int(p) for p in _split(os.getenv("QUOTE_ADMIN_TELEGRAM_IDS", "")) if p.lstrip("-").isdigit()}
ADMIN_IRC_NICKS = {p.lower() for p in _split(os.getenv("QUOTE_ADMIN_IRC_NICKS", ""))}
BANNED = [p.lower() for p in _split(os.getenv("QUOTE_BANNED", ""))]


def _n(value: int) -> str:
    """A number with Italian thousands dots: 1.000."""
    return f"{value:,}".replace(",", ".")


def is_telegram_admin(telegram_user_id) -> bool:
    return telegram_user_id in ADMIN_TELEGRAM_IDS


def is_irc_admin(nick: str) -> bool:
    return (nick or "").lower() in ADMIN_IRC_NICKS


# ── the announcer's cache ──────────────────────────────────────────────────────────────────────────
_cache: Optional[list[str]] = None
_cache_lock = threading.Lock()


def _invalidate() -> None:
    global _cache
    with _cache_lock:
        _cache = None


def random_quote() -> Optional[str]:
    """One random quote from the pool, or None when it is empty (or the database is unreachable)."""
    global _cache
    if _cache is None:
        with _cache_lock:
            if _cache is None:
                try:
                    from database import get_db
                    with get_db() as db:
                        _cache = [t for (t,) in db.query(Quote.text).order_by(Quote.id).all()]
                except Exception as exc:
                    logger.warning("Quotes load failed: %s", exc)
                    return None
    return random.choice(_cache) if _cache else None


def ensure_seeded() -> int:
    """Fill an empty quotes table from announcer_quotes.json (once). Returns the quotes added."""
    from database import get_db
    with get_db() as db:
        if db.query(Quote.id).first() is not None:
            return 0
        try:
            with open(_SEED_FILE, encoding="utf-8") as fh:
                data = json.load(fh)
        except Exception as exc:
            logger.warning("Quote seed file unreadable: %s", exc)
            return 0
        now = int(time.time())
        seen = set()
        for q in data:
            if isinstance(q, str) and q.strip() and q not in seen:
                seen.add(q)
                db.add(Quote(text=q, created_at=now))
        logger.info("Seeded %d quotes", len(seen))
    _invalidate()
    return len(seen)


# ── commands ───────────────────────────────────────────────────────────────────────────────────────
def strip_mentions(text: str) -> str:
    """Drop every "@name" (a run of @ starting a word followed by a name), as the old bot did."""
    return re.sub(r"(?<![A-Za-z0-9_])@+(?=[A-Za-z0-9_])", "", text).strip()


def add_quote(db, player: Player, raw: str, prefix: str = "/") -> str:
    if not raw.strip():
        return f"Uso: {prefix}addquote <testo>. Costa {_n(QUOTE_COST)} palline grigie."
    quote = strip_mentions(raw)
    if not quote or any(piece in quote.lower() for piece in BANNED):
        return f"{player.username} questa citazione non si può aggiungere: nessun addebito."
    if db.query(Quote.id).filter(Quote.text == quote).first() is not None:
        return "Citazione già presente o non salvabile: nessun addebito."
    gray = find_or_create_balls_item(db, SHIP_BALL_COLOR)
    ships = db.query(Ship).filter(Ship.owner_id == player.id).order_by(Ship.id).all()
    payer = next((s for s in ships if ship_item_qty(db, s, gray) >= QUOTE_COST), None)
    if payer is None or not pay_ship_balls(db, payer, QUOTE_COST, color=SHIP_BALL_COLOR):
        have = max((ship_item_qty(db, s, gray) for s in ships), default=0)
        return (f"{player.username} ti servono {_n(QUOTE_COST)} palline grigie nella stiva della nave per "
                f"aggiungere una citazione (ne hai {_n(have)}).")
    db.add(Quote(text=quote, author_id=player.id, created_at=int(time.time())))
    db.flush()
    from api.services.after_commit import enqueue_after_commit
    enqueue_after_commit(db, _invalidate)
    logger.info("Quote added by %s", player.username)
    return f"{player.username} hai aggiunto la citazione spendendo {_n(QUOTE_COST)} palline grigie!\n\n{quote}"


def quote_page(db, page_arg: str, prefix: str = "/") -> str:
    rows = (
        db.query(Quote.text, Player.username)
        .outerjoin(Player, Player.id == Quote.author_id)
        .order_by(Quote.id)
        .all()
    )
    if not rows:
        return "Nessuna citazione in collezione."
    pages = (len(rows) - 1) // QUOTES_PAGE_SIZE + 1
    requested = int(page_arg) if page_arg.strip().isdigit() and int(page_arg) > 0 else 1
    page = min(requested, pages)
    offset = (page - 1) * QUOTES_PAGE_SIZE
    shown = rows[offset:offset + QUOTES_PAGE_SIZE]
    lines = [f"Citazioni {offset + 1}-{offset + len(shown)} di {len(rows)} (pagina {page}/{pages}):"]
    for i, (text, author) in enumerate(shown):
        flat = " ".join(text.split())   # one line per quote in the list
        cut = flat if len(flat) <= _SHOWN_CHARS else flat[:_SHOWN_CHARS - 3] + "…"
        lines.append(f"{offset + 1 + i}) {cut}{f' — {author}' if author else ''}")
    if pages > 1:
        lines.append("")
        lines.append(f"Usa {prefix}quotes <pagina> per le altre pagine.")
    return "\n".join(lines)


def delete_quote(db, selector: str, prefix: str = "/") -> str:
    selector = selector.strip()
    if not selector:
        return f"Uso: {prefix}delquote <numero da {prefix}quotes | testo esatto>."
    target = None
    if selector.isdigit():
        n = int(selector)
        if n > 0:
            target = db.query(Quote).order_by(Quote.id).offset(n - 1).limit(1).one_or_none()
    if target is None:
        target = db.query(Quote).filter(Quote.text == selector).one_or_none()
    if target is None:
        return "Citazione non trovata."
    removed = target.text
    db.delete(target)
    db.flush()
    from api.services.after_commit import enqueue_after_commit
    enqueue_after_commit(db, _invalidate)
    logger.info("Quote deleted")
    return f"Citazione eliminata: {removed}"


# ── chat entry points (own transaction each) ───────────────────────────────────────────────────────
NOT_LINKED = "Per aggiungere una citazione collega prima il tuo account di gioco: {how}."
NOT_ADMIN_LIST = "Solo gli amministratori possono vedere le citazioni."
NOT_ADMIN_DELETE = "Solo gli amministratori possono eliminare le citazioni."


def run_command(command: str, argument: str, *, player_lookup, admin: bool, prefix: str, how_to_link: str) -> str:
    """Run addquote/quotes/delquote for a chat sender. `player_lookup(db)` returns the linked Player or
    None. Returns the reply."""
    from database import get_db
    with get_db() as db:
        if command == "addquote":
            player = player_lookup(db)
            if player is None:
                return NOT_LINKED.format(how=how_to_link)
            return add_quote(db, player, argument, prefix)
        if command == "quotes":
            return quote_page(db, argument, prefix) if admin else NOT_ADMIN_LIST
        if command == "delquote":
            return delete_quote(db, argument, prefix) if admin else NOT_ADMIN_DELETE
    return ""
