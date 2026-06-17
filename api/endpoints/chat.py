"""Direct message endpoints."""
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from api.database import get_db
from api.endpoints._deps import get_current_player_dep, or_404
from api.schemas.chat import (
    ConversationResponse,
    DirectMessageResponse,
    DmSendRequest,
    PlanetChatMessageResponse,
    PlanetChatResponse,
    PlanetChatSendRequest,
)
from api.services.chat_service import (
    get_dm_history,
    get_planet_chat_history,
    send_direct_message,
    send_planet_chat_message,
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


@router.get("/{ship_id}/planet-chat", response_model=PlanetChatResponse)
def get_ship_planet_chat(
    ship_id: int,
    db: Session = Depends(get_db),
    current_player=Depends(get_current_player_dep),
):
    """Public chat for the planet the ship is currently at (room keyed by the ship's node; sanctuaries)."""
    ship = or_404(get_ship_by_id(db, ship_id), "Ship not found")
    if ship.owner_id != current_player.id and not (current_player.is_admin or current_player.is_owner):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Not your ship")
    return get_planet_chat_history(db, ship)


@router.post("/{ship_id}/planet-chat", response_model=PlanetChatMessageResponse, status_code=201)
def post_ship_planet_chat(
    ship_id: int,
    body: PlanetChatSendRequest,
    db: Session = Depends(get_db),
    current_player=Depends(get_current_player_dep),
):
    ship = or_404(get_ship_by_id(db, ship_id), "Ship not found")
    if ship.owner_id != current_player.id and not (current_player.is_admin or current_player.is_owner):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Not your ship")
    return send_planet_chat_message(db, ship, body.text)
