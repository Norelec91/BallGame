"""Database primitives for external-service terminals: the per-item connection
(ExternalTerminal), per-player conversations (TerminalSession), and their message
log (TerminalMessage). Higher-level rules live in api/services/terminal_service.py."""
import secrets
import time

from sqlalchemy.orm import Session

from models import ExternalTerminal, ItemCatalog, TerminalMessage, TerminalSession


def _token(prefix: str) -> str:
    return f"{prefix}{secrets.token_urlsafe(24)}"


def get_terminal_by_catalog(db: Session, catalog_id: int) -> ExternalTerminal | None:
    return (
        db.query(ExternalTerminal)
        .filter(ExternalTerminal.catalog_id == catalog_id)
        .one_or_none()
    )


def get_or_create_terminal(db: Session, catalog_id: int, owner_id: int | None) -> ExternalTerminal:
    """The terminal bound to a catalog item, minting its shared token on first use."""
    terminal = get_terminal_by_catalog(db, catalog_id)
    if terminal is None:
        terminal = ExternalTerminal(
            catalog_id=catalog_id,
            owner_id=owner_id,
            token=_token("trm_"),
            created_at=int(time.time()),
        )
        db.add(terminal)
        db.flush()
    return terminal


def get_terminal_by_token(db: Session, token: str) -> ExternalTerminal | None:
    return db.query(ExternalTerminal).filter(ExternalTerminal.token == token).one_or_none()


def terminals_for_owner(db: Session, owner_id: int) -> list[tuple[ExternalTerminal, str]]:
    """The terminals a player created, each paired with its item name, newest first."""
    rows = (
        db.query(ExternalTerminal, ItemCatalog.name)
        .join(ItemCatalog, ExternalTerminal.catalog_id == ItemCatalog.id)
        .filter(ExternalTerminal.owner_id == owner_id)
        .order_by(ExternalTerminal.created_at.desc(), ExternalTerminal.id.desc())
        .all()
    )
    return [(t, name) for t, name in rows]


def rotate_token(db: Session, terminal: ExternalTerminal) -> str:
    """Mint a fresh token, invalidating the old one (anything polling with it stops authenticating)."""
    terminal.token = _token("trm_")
    db.flush()
    return terminal.token


def get_or_create_session(db: Session, terminal_id: int, player_id: int) -> TerminalSession:
    """The single open conversation between a player and a terminal."""
    now = int(time.time())
    session = (
        db.query(TerminalSession)
        .filter(
            TerminalSession.terminal_id == terminal_id,
            TerminalSession.player_id == player_id,
        )
        .one_or_none()
    )
    if session is None:
        session = TerminalSession(
            terminal_id=terminal_id,
            player_id=player_id,
            session_token=_token("ses_"),
            created_at=now,
            last_active_at=now,
        )
        db.add(session)
        db.flush()
    return session


def get_session_by_token(db: Session, session_token: str) -> TerminalSession | None:
    return (
        db.query(TerminalSession)
        .filter(TerminalSession.session_token == session_token)
        .one_or_none()
    )


def touch_session(db: Session, session: TerminalSession) -> None:
    session.last_active_at = int(time.time())


def add_message(db: Session, session_id: int, direction: str, text: str) -> TerminalMessage:
    msg = TerminalMessage(
        session_id=session_id,
        direction=direction,
        text=text,
        created_at=int(time.time()),
    )
    db.add(msg)
    db.flush()
    return msg


def messages_after(db: Session, session_id: int, after_id: int = 0, limit: int = 100) -> list:
    """Messages in a session with id > after_id, oldest→newest (the player-side poll cursor)."""
    return (
        db.query(TerminalMessage)
        .filter(TerminalMessage.session_id == session_id, TerminalMessage.id > after_id)
        .order_by(TerminalMessage.id.asc())
        .limit(limit)
        .all()
    )


def inbound_after(db: Session, terminal_id: int, after_id: int = 0, limit: int = 100) -> list:
    """Player ('in') messages across all of a terminal's sessions, oldest→newest. Each row's
    session carries the session_token the external service answers to (the external-side poll)."""
    return (
        db.query(TerminalMessage)
        .join(TerminalSession, TerminalMessage.session_id == TerminalSession.id)
        .filter(
            TerminalSession.terminal_id == terminal_id,
            TerminalMessage.direction == "in",
            TerminalMessage.id > after_id,
        )
        .order_by(TerminalMessage.id.asc())
        .limit(limit)
        .all()
    )
