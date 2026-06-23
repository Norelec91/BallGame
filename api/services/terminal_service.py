"""Terminal service: the rules around player <-> external-service conversations.

Two sides poll a shared message log:
  - the player's in-game chat view reads/writes its own session (JWT-authenticated);
  - the external service reads pending player input and posts replies, authenticated
    by the per-terminal token. The game never calls out — services poll us.
"""
from fastapi import HTTPException

from models import ExternalTerminal, TerminalSession
from repositories.terminals import (
    add_message,
    get_session_by_token,
    inbound_after,
    messages_after,
    rotate_token,
    terminals_for_owner,
    touch_session,
)


# ── player-facing (caller is the session owner) ───────────────────────────────
def _owned_session(db, session_token: str, player_id: int) -> TerminalSession:
    session = get_session_by_token(db, session_token)
    if session is None:
        raise HTTPException(status_code=404, detail="Terminal session not found")
    if session.player_id != player_id:
        raise HTTPException(status_code=403, detail="Not your terminal session")
    return session


def list_messages(db, session_token: str, player_id: int, after_id: int = 0) -> list:
    session = _owned_session(db, session_token, player_id)
    return messages_after(db, session.id, after_id)


def post_input(db, session_token: str, player_id: int, text: str):
    text = (text or "").strip()
    if not text:
        raise HTTPException(status_code=400, detail="Message is required")
    session = _owned_session(db, session_token, player_id)
    msg = add_message(db, session.id, "in", text)
    touch_session(db, session)
    return msg


# ── owner-facing (manage your own terminals) ──────────────────────────────────
def list_owned(db, owner_id: int) -> list[dict]:
    return [
        {"id": t.id, "name": name, "token": t.token, "created_at": t.created_at}
        for t, name in terminals_for_owner(db, owner_id)
    ]


def rotate(db, terminal_id: int, owner_id: int) -> str:
    terminal = db.get(ExternalTerminal, terminal_id)
    if terminal is None:
        raise HTTPException(status_code=404, detail="Terminal not found")
    if terminal.owner_id != owner_id:
        raise HTTPException(status_code=403, detail="Not your terminal")
    return rotate_token(db, terminal)


# ── external-service facing (caller is authenticated by the terminal token) ────
def list_inbound(db, terminal: ExternalTerminal, after_id: int = 0) -> list:
    rows = inbound_after(db, terminal.id, after_id)
    # Carry the session_token so the service knows which conversation to answer.
    by_session = {s.id: s for s in db.query(TerminalSession).filter(TerminalSession.terminal_id == terminal.id).all()}
    out = []
    for m in rows:
        session = by_session.get(m.session_id)
        if session is not None:
            out.append({"id": m.id, "session_token": session.session_token, "text": m.text, "created_at": m.created_at})
    return out


def post_outbound(db, terminal: ExternalTerminal, session_token: str, text: str):
    text = (text or "").strip()
    if not text:
        raise HTTPException(status_code=400, detail="Message is required")
    session = get_session_by_token(db, session_token)
    if session is None or session.terminal_id != terminal.id:
        raise HTTPException(status_code=404, detail="Terminal session not found")
    msg = add_message(db, session.id, "out", text)
    touch_session(db, session)
    return msg
