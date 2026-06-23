"""Terminal web API.

Player-facing routes (JWT) drive the in-game terminal chat view: poll the session's
messages and post the player's input. External-facing routes are how a player-built
external service attaches to its terminal — authenticated by the per-terminal token
(header `X-Terminal-Token`), it polls pending player input and posts replies.
"""
from typing import Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Query, status

from api.database import get_db
from api.endpoints._deps import get_current_player_dep
from api.schemas.terminal import (
    OwnedTerminalResponse,
    OwnedTerminalsResponse,
    RotateTokenResponse,
    TerminalInboundResponse,
    TerminalInputRequest,
    TerminalMessageResponse,
    TerminalMessagesResponse,
    TerminalOutboundRequest,
)
from api.services.terminal_service import (
    list_inbound,
    list_messages,
    list_owned,
    post_input,
    post_outbound,
    rotate,
)
from repositories.terminals import get_terminal_by_token

router = APIRouter(prefix="/terminal", tags=["terminal"])


def get_terminal_by_token_dep(
    x_terminal_token: Optional[str] = Header(None),
    db=Depends(get_db),
):
    if not x_terminal_token:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Missing terminal token")
    terminal = get_terminal_by_token(db, x_terminal_token.strip())
    if terminal is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid terminal token")
    return terminal


# ── owner-facing (manage your own terminals) ──────────────────────────────────
@router.get("/mine", response_model=OwnedTerminalsResponse)
def get_my_terminals(db=Depends(get_db), current_player=Depends(get_current_player_dep)):
    rows = list_owned(db, current_player.id)
    return OwnedTerminalsResponse(
        terminals=[OwnedTerminalResponse(**r) for r in rows],
        count=len(rows),
    )


@router.post("/{terminal_id}/rotate", response_model=RotateTokenResponse)
def rotate_terminal_token(
    terminal_id: int,
    db=Depends(get_db),
    current_player=Depends(get_current_player_dep),
):
    token = rotate(db, terminal_id, current_player.id)
    return RotateTokenResponse(id=terminal_id, token=token)


# ── player-facing (in-game chat view) ─────────────────────────────────────────
@router.get("/sessions/{session_token}/messages", response_model=TerminalMessagesResponse)
def get_session_messages(
    session_token: str,
    after: int = Query(0, ge=0),
    db=Depends(get_db),
    current_player=Depends(get_current_player_dep),
):
    rows = list_messages(db, session_token, current_player.id, after)
    return TerminalMessagesResponse(
        messages=[TerminalMessageResponse.from_msg(m) for m in rows],
        count=len(rows),
    )


@router.post("/sessions/{session_token}/input", response_model=TerminalMessageResponse)
def post_session_input(
    session_token: str,
    body: TerminalInputRequest,
    db=Depends(get_db),
    current_player=Depends(get_current_player_dep),
):
    msg = post_input(db, session_token, current_player.id, body.text)
    return TerminalMessageResponse.from_msg(msg)


# ── external-service facing (per-terminal token) ──────────────────────────────
@router.get("/external/messages", response_model=TerminalInboundResponse)
def get_external_messages(
    after: int = Query(0, ge=0),
    terminal=Depends(get_terminal_by_token_dep),
    db=Depends(get_db),
):
    rows = list_inbound(db, terminal, after)
    return TerminalInboundResponse(messages=rows, count=len(rows))


@router.post("/external/messages", response_model=TerminalMessageResponse)
def post_external_message(
    body: TerminalOutboundRequest,
    terminal=Depends(get_terminal_by_token_dep),
    db=Depends(get_db),
):
    msg = post_outbound(db, terminal, body.session_token, body.text)
    return TerminalMessageResponse.from_msg(msg)
