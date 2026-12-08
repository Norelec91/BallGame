"""Link a game account to a Telegram user and/or an IRC nick, so the player can take TheConquister37
by writing the trigger phrase in the chats (api/services/conquister_planet_service.claim_from_chat).

The request starts in the chat: "/link <game username>" to the Telegram bot, or "!link <game username>"
on IRC (accepted only from a nick identified with NickServ: the IRC side checks that with WHOIS first).
It creates a ChatLinkRequest and pushes a 'chat_link_request' SSE event, so the game shows the player a
confirm/decline pop-up; only a confirmed request links the account. Requests expire after
CHAT_LINK_REQUEST_TTL. The player can unlink either chat account from the Profile.

Chat replies are intentionally in Italian, like the rest of the Telegram/IRC game text (see CLAUDE.md).
"""
import logging
import time
from typing import Optional

from fastapi import HTTPException
from sqlalchemy import func

from game.constants import CONQUISTER_NAME
from models import ChatLinkRequest, Player
from api.services.after_commit import publish_after_commit
from repositories.notifications import add_notification

logger = logging.getLogger(__name__)

CHAT_LINK_REQUEST_TTL = 15 * 60
TRIGGER_PHRASE = f"We @{CONQUISTER_NAME}"
KINDS = ("telegram", "irc")
_LABEL = {"telegram": "Telegram", "irc": "IRC"}


# ── chat side ──────────────────────────────────────────────────────────────────────────────────────
def _game_player(db, username: str) -> Optional[Player]:
    """A real (non-system) player by username, case-insensitive."""
    return (db.query(Player)
            .filter(func.lower(Player.username) == (username or "").strip().lower(), Player.id > 0)
            .one_or_none())


def _handle_label(req: ChatLinkRequest) -> str:
    if req.kind == "telegram":
        return f"@{req.handle}" if req.handle else "an account without a username"
    return req.handle or "?"


def request_payload(req: ChatLinkRequest) -> dict:
    return {"id": req.id, "kind": req.kind, "kind_label": _LABEL[req.kind], "handle": _handle_label(req),
            "expires_at": req.created_at + CHAT_LINK_REQUEST_TTL}


def _request(db, kind: str, username: str, telegram_user_id: Optional[int], handle: Optional[str]) -> str:
    player = _game_player(db, username)
    if player is None:
        return f'Nessun giocatore si chiama "{username}". Usa il tuo nome utente del gioco.'
    # One pending request per (player, kind): a newer one replaces it.
    db.query(ChatLinkRequest).filter(ChatLinkRequest.player_id == player.id,
                                     ChatLinkRequest.kind == kind).delete(synchronize_session=False)
    req = ChatLinkRequest(player_id=player.id, kind=kind, telegram_user_id=telegram_user_id,
                          handle=(handle or "")[:32] or None, created_at=int(time.time()))
    db.add(req)
    db.flush()
    add_notification(db, player.id, f"{_LABEL[kind]} {_handle_label(req)} asked to link to your account: "
                                    "confirm or decline it in the game (Profile).")
    publish_after_commit(db, player.id, "chat_link_request", request_payload(req))
    logger.info("Chat link requested (%s) for player %d", kind, player.id)
    return (f"Richiesta inviata a {player.username}: conferma nel gioco (compare una finestra, "
            "oppure Profilo) entro 15 minuti.")


def request_telegram_now(username: str, telegram_user_id: int, telegram_username: Optional[str]) -> str:
    from database import get_db
    with get_db() as db:
        return _request(db, "telegram", username, telegram_user_id, telegram_username)


def request_irc_now(username: str, nick: str) -> str:
    from database import get_db
    with get_db() as db:
        return _request(db, "irc", username, None, nick)


# ── game side ──────────────────────────────────────────────────────────────────────────────────────
def pending_requests(db, player: Player) -> list[ChatLinkRequest]:
    """The player's unexpired requests (expired ones are dropped on the way)."""
    cutoff = int(time.time()) - CHAT_LINK_REQUEST_TTL
    db.query(ChatLinkRequest).filter(ChatLinkRequest.player_id == player.id,
                                     ChatLinkRequest.created_at < cutoff).delete(synchronize_session=False)
    return (db.query(ChatLinkRequest).filter(ChatLinkRequest.player_id == player.id)
            .order_by(ChatLinkRequest.id.asc()).all())


def links_payload(db, player: Player) -> dict:
    return {
        "telegram": (f"@{player.telegram_username}" if player.telegram_username else "linked")
                    if player.telegram_user_id else None,
        "irc": player.irc_nick,
        "pending": [request_payload(r) for r in pending_requests(db, player)],
        "trigger": TRIGGER_PHRASE,
    }


def _own_request(db, player: Player, request_id: int) -> ChatLinkRequest:
    req = next((r for r in pending_requests(db, player) if r.id == request_id), None)
    if req is None:
        raise HTTPException(status_code=404, detail="Link request not found or expired")
    return req


def confirm_request(db, player: Player, request_id: int) -> None:
    req = _own_request(db, player, request_id)
    if req.kind == "telegram":
        for other in db.query(Player).filter(Player.telegram_user_id == req.telegram_user_id,
                                             Player.id != player.id):
            other.telegram_user_id = other.telegram_username = None
        db.flush()
        player.telegram_user_id = req.telegram_user_id
        player.telegram_username = req.handle
    else:
        for other in db.query(Player).filter(func.lower(Player.irc_nick) == req.handle.lower(),
                                             Player.id != player.id):
            other.irc_nick = None
        db.flush()
        player.irc_nick = req.handle
    db.delete(req)
    logger.info("Chat link confirmed (%s) for player %d", req.kind, player.id)


def decline_request(db, player: Player, request_id: int) -> None:
    db.delete(_own_request(db, player, request_id))


def unlink(db, player: Player, kind: str) -> None:
    if kind not in KINDS:
        raise HTTPException(status_code=404, detail="Unknown chat")
    if kind == "telegram":
        player.telegram_user_id = player.telegram_username = None
    else:
        player.irc_nick = None


# ── the trigger ────────────────────────────────────────────────────────────────────────────────────
HOWTO_TELEGRAM = ("Per collegare il tuo account di gioco scrivimi /link <nome utente del gioco>, "
                  "poi conferma nel gioco.")
NOT_LINKED_TELEGRAM = ("Per prendere il trono collega prima il tuo account di gioco: "
                       "scrivi /link <nome utente del gioco> e conferma nel gioco.")
NOT_LINKED_IRC = ("Per prendere il trono collega prima il tuo account di gioco: "
                  "scrivimi in privato !link <nome utente del gioco> e conferma nel gioco.")
NOT_IDENTIFIED_IRC = "Il tuo nick non è identificato con NickServ: identificati e riprova."


def player_for_telegram(db, telegram_user_id: int) -> Optional[Player]:
    return db.query(Player).filter(Player.telegram_user_id == telegram_user_id).one_or_none()


def player_for_irc(db, nick: str) -> Optional[Player]:
    return db.query(Player).filter(func.lower(Player.irc_nick) == nick.lower()).one_or_none()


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
