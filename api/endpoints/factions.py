"""Faction endpoints: create, invite-only membership, leadership, disband, and faction chat.

Route order note: the fixed /invites paths are declared before the dynamic /{faction_id} routes so
they are not captured by the id matcher (see CLAUDE.md API conventions)."""
from fastapi import APIRouter, Depends, status
from sqlalchemy.orm import Session

from api.database import get_db
from api.endpoints._deps import get_current_player_dep
from api.schemas.faction import (
    CreateFactionRequest,
    FactionChatMessageResponse,
    FactionChatResponse,
    FactionChatSendRequest,
    FactionPanelResponse,
    InviteRequest,
    TransferRequest,
)
from api.services import faction_service
from api.services.chat_service import get_faction_chat_history, send_faction_chat_message

router = APIRouter(prefix="/factions", tags=["factions"])


@router.get("/mine", response_model=FactionPanelResponse)
def read_my_faction(db: Session = Depends(get_db), current_player=Depends(get_current_player_dep)):
    """The current player's faction panel: their faction + members when affiliated, else pending invites."""
    return faction_service.get_panel(db, current_player)


@router.post("/", response_model=FactionPanelResponse, status_code=201)
def create_faction(
    body: CreateFactionRequest,
    db: Session = Depends(get_db),
    current_player=Depends(get_current_player_dep),
):
    return faction_service.create(db, current_player, body.name, body.tag)


@router.post("/invites/{invite_id}/accept", response_model=FactionPanelResponse)
def accept_invite(invite_id: int, db: Session = Depends(get_db), current_player=Depends(get_current_player_dep)):
    return faction_service.accept_invite(db, current_player, invite_id)


@router.post("/invites/{invite_id}/decline", status_code=204)
def decline_invite(invite_id: int, db: Session = Depends(get_db), current_player=Depends(get_current_player_dep)):
    faction_service.decline_invite(db, current_player, invite_id)
    return None


@router.post("/{faction_id}/invite", status_code=204)
def invite_player(
    faction_id: int,
    body: InviteRequest,
    db: Session = Depends(get_db),
    current_player=Depends(get_current_player_dep),
):
    faction_service.invite(db, current_player, body.player_id)
    return None


@router.post("/{faction_id}/transfer", response_model=FactionPanelResponse)
def transfer_leadership(
    faction_id: int,
    body: TransferRequest,
    db: Session = Depends(get_db),
    current_player=Depends(get_current_player_dep),
):
    return faction_service.transfer_leadership(db, current_player, body.player_id)


@router.post("/{faction_id}/leave", response_model=FactionPanelResponse)
def leave_faction(faction_id: int, db: Session = Depends(get_db), current_player=Depends(get_current_player_dep)):
    return faction_service.leave(db, current_player)


@router.post("/{faction_id}/kick", response_model=FactionPanelResponse)
def kick_member(
    faction_id: int,
    body: TransferRequest,
    db: Session = Depends(get_db),
    current_player=Depends(get_current_player_dep),
):
    return faction_service.kick(db, current_player, body.player_id)


@router.delete("/{faction_id}", status_code=204)
def disband_faction(faction_id: int, db: Session = Depends(get_db), current_player=Depends(get_current_player_dep)):
    faction_service.disband(db, current_player)
    return None


@router.get("/{faction_id}/chat", response_model=FactionChatResponse)
def read_faction_chat(faction_id: int, db: Session = Depends(get_db), current_player=Depends(get_current_player_dep)):
    return get_faction_chat_history(db, current_player)


@router.post("/{faction_id}/chat", response_model=FactionChatMessageResponse, status_code=201)
def post_faction_chat(
    faction_id: int,
    body: FactionChatSendRequest,
    db: Session = Depends(get_db),
    current_player=Depends(get_current_player_dep),
):
    return send_faction_chat_message(db, current_player, body.text)
