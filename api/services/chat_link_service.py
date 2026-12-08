"""Link a game account to a Telegram user and/or an IRC nick, so the player can take TheConquister37
by writing the trigger phrase in the chats (api/services/conquister_planet_service.claim_from_chat).

The web app issues a short-lived link code (POST /auth/chat-link). The player hands it to the bot:
on Telegram with "/start <code>" (the t.me deep link) or "/link <code>" in a private chat; on IRC with
"!link <code>" in a private message, accepted only from a nick identified with NickServ (the IRC
side checks that with WHOIS before calling link_irc). Codes are stateless: "<player id>_<expiry>_<hmac>",
signed with the JWT secret, so nothing is stored until the link is made.

Chat replies are intentionally in Italian, like the rest of the Telegram/IRC game text (see CLAUDE.md).
"""
import hashlib
import hmac
import logging
import time
from typing import Optional

from sqlalchemy import func

from game.constants import CONQUISTER_NAME
from models import Player

logger = logging.getLogger(__name__)

LINK_CODE_TTL_SECONDS = 15 * 60
_SIG_CHARS = 12
TRIGGER_PHRASE = f"We @{CONQUISTER_NAME}"


def _sign(player_id: int, expires: int) -> str:
    from api.services.auth_service import SECRET_KEY
    digest = hmac.new(SECRET_KEY.encode(), f"chat-link:{player_id}:{expires}".encode(), hashlib.sha256)
    return digest.hexdigest()[:_SIG_CHARS]


def make_link_code(player_id: int, now: Optional[int] = None) -> tuple[str, int]:
    """A fresh link code for the player and its expiry (epoch seconds)."""
    expires = (int(time.time()) if now is None else now) + LINK_CODE_TTL_SECONDS
    return f"{player_id}_{expires}_{_sign(player_id, expires)}", expires


def verify_link_code(code: str, now: Optional[int] = None) -> Optional[int]:
    """The player id a valid, unexpired code was issued for; None otherwise."""
    try:
        pid_s, exp_s, sig = (code or "").strip().split("_")
        player_id, expires = int(pid_s), int(exp_s)
    except ValueError:
        return None
    if expires < (int(time.time()) if now is None else now):
        return None
    if not hmac.compare_digest(sig, _sign(player_id, expires)):
        return None
    return player_id


def _player_for_code(db, code: str) -> Optional[Player]:
    player_id = verify_link_code(code)
    return db.get(Player, player_id) if player_id is not None else None


_BAD_CODE = "Codice non valido o scaduto: generane uno nuovo dal Profilo della web app."


def link_telegram(db, code: str, telegram_user_id: int, telegram_username: Optional[str]) -> str:
    """Link the Telegram user to the code's player (moving it off any other account). Returns the reply."""
    player = _player_for_code(db, code)
    if player is None:
        return _BAD_CODE
    for other in db.query(Player).filter(Player.telegram_user_id == telegram_user_id, Player.id != player.id):
        other.telegram_user_id = None
        other.telegram_username = None
    db.flush()
    player.telegram_user_id = telegram_user_id
    player.telegram_username = (telegram_username or "")[:32] or None
    logger.info("Telegram user linked to player %d", player.id)
    return (f"Fatto! Questo account Telegram è collegato a {player.username}. "
            f'Scrivi "{TRIGGER_PHRASE}" nel gruppo per prendere il trono.')


def link_irc(db, code: str, nick: str) -> str:
    """Link the (NickServ-identified) IRC nick to the code's player. Returns the reply."""
    player = _player_for_code(db, code)
    if player is None:
        return _BAD_CODE
    nick = nick[:32]
    for other in db.query(Player).filter(func.lower(Player.irc_nick) == nick.lower(), Player.id != player.id):
        other.irc_nick = None
    db.flush()
    player.irc_nick = nick
    logger.info("IRC nick linked to player %d", player.id)
    return (f"Fatto! Il nick {nick} è collegato a {player.username}. "
            f'Scrivi "{TRIGGER_PHRASE}" nel canale per prendere il trono.')


def player_for_telegram(db, telegram_user_id: int) -> Optional[Player]:
    return db.query(Player).filter(Player.telegram_user_id == telegram_user_id).one_or_none()


def player_for_irc(db, nick: str) -> Optional[Player]:
    return db.query(Player).filter(func.lower(Player.irc_nick) == nick.lower()).one_or_none()


NOT_LINKED_TELEGRAM = ("Per prendere il trono collega prima il tuo account di gioco: "
                       "Profilo nella web app → Chat → Collega Telegram.")
NOT_LINKED_IRC = ("Per prendere il trono collega prima il tuo account di gioco: genera un codice dal Profilo "
                  "della web app e scrivimi in privato: !link <codice>")
NOT_IDENTIFIED_IRC = "Il tuo nick non è identificato con NickServ: identificati e riprova."


def claim_by_telegram(telegram_user_id: int) -> Optional[str]:
    """A Telegram user wrote the trigger phrase. Returns a reply for the chat, or None when the public
    announcement is the answer."""
    from database import get_db
    from api.services.conquister_planet_service import claim_from_chat
    with get_db() as db:
        player = player_for_telegram(db, telegram_user_id)
        if player is None:
            return NOT_LINKED_TELEGRAM
        return claim_from_chat(db, player)


def claim_by_irc(nick: str) -> Optional[str]:
    """An identified IRC nick wrote the trigger phrase. Same contract as claim_by_telegram."""
    from database import get_db
    from api.services.conquister_planet_service import claim_from_chat
    with get_db() as db:
        player = player_for_irc(db, nick)
        if player is None:
            return NOT_LINKED_IRC
        return claim_from_chat(db, player)


def link_telegram_now(code: str, telegram_user_id: int, telegram_username: Optional[str]) -> str:
    from database import get_db
    with get_db() as db:
        return link_telegram(db, code, telegram_user_id, telegram_username)


def link_irc_now(code: str, nick: str) -> str:
    from database import get_db
    with get_db() as db:
        return link_irc(db, code, nick)
