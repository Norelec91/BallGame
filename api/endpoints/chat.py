"""Direct message endpoints."""
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from api.database import get_db
from api.endpoints._deps import get_current_player_dep, or_404
from api.schemas.chat import (
    ConversationResponse,
    DirectMessageResponse,
    DmSendRequest,
    SanctuaryChatResponse,
    SanctuaryMessageResponse,
    SanctuarySendRequest,
)
from api.services.chat_service import (
    get_dm_history,
    get_sanctuary_history,
    send_direct_message,
    send_sanctuary_message,
)
from api.services.ship_service import get_ship_by_id

router = APIRouter(prefix="/ships", tags=["chat"])


@router.get("/{ship_id}/dm/{target_player_id}", response_model=ConversationResponse)
def get_ship_dm(
    ship_id: int,
    target_player_id: int,
    db: Session = Depends(get_db),
    current_player=Depends(get_current_player_dep),
):
    ship = or_404(get_ship_by_id(db, ship_id), "Ship not found")
    if ship.owner_id != current_player.id and not (current_player.is_admin or current_player.is_owner):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Not your ship")
    return get_dm_history(db, current_player.id, target_player_id)


@router.post("/{ship_id}/dm/{target_player_id}", response_model=DirectMessageResponse, status_code=201)
def post_ship_dm(
    ship_id: int,
    target_player_id: int,
    body: DmSendRequest,
    db: Session = Depends(get_db),
    current_player=Depends(get_current_player_dep),
):
    ship = or_404(get_ship_by_id(db, ship_id), "Ship not found")
    if ship.owner_id != current_player.id and not (current_player.is_admin or current_player.is_owner):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Not your ship")
    return send_direct_message(db, ship, target_player_id, body.text)


@router.get("/{ship_id}/sanctuary-chat", response_model=SanctuaryChatResponse)
def get_ship_sanctuary_chat(
    ship_id: int,
    db: Session = Depends(get_db),
    current_player=Depends(get_current_player_dep),
):
    """Public chat for the sanctuary the ship is currently at (room keyed by the ship's node)."""
    ship = or_404(get_ship_by_id(db, ship_id), "Ship not found")
    if ship.owner_id != current_player.id and not (current_player.is_admin or current_player.is_owner):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Not your ship")
    return get_sanctuary_history(db, ship)


@router.post("/{ship_id}/sanctuary-chat", response_model=SanctuaryMessageResponse, status_code=201)
def post_ship_sanctuary_chat(
    ship_id: int,
    body: SanctuarySendRequest,
    db: Session = Depends(get_db),
    current_player=Depends(get_current_player_dep),
):
    ship = or_404(get_ship_by_id(db, ship_id), "Ship not found")
    if ship.owner_id != current_player.id and not (current_player.is_admin or current_player.is_owner):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Not your ship")
    return send_sanctuary_message(db, ship, body.text)
