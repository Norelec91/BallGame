"""Auth endpoints: register, login, and profile update."""
from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, ConfigDict, Field
from typing import Optional

from api.database import get_db
from api.endpoints._deps import get_current_player_dep
from api.schemas.limits import (
    PASSWORD_MAX_LENGTH,
    PLANET_NAME_MAX_LENGTH,
    USERNAME_MAX_LENGTH,
)
from api.schemas.player import PlayerResponse
from api.services.auth_service import login_player, register_player, update_profile
from sqlalchemy.orm import Session

router = APIRouter(prefix="/auth", tags=["auth"])


class RegisterRequest(BaseModel):
    username: str = Field(..., max_length=USERNAME_MAX_LENGTH)
    password: str = Field(..., max_length=PASSWORD_MAX_LENGTH)
    confirm_password: Optional[str] = Field(default=None, max_length=PASSWORD_MAX_LENGTH)
    # Optional: blank → the server assigns a default "<username>'s Planet".
    planet_name: Optional[str] = Field(default=None, max_length=PLANET_NAME_MAX_LENGTH)


class LoginRequest(BaseModel):
    username: str = Field(..., max_length=USERNAME_MAX_LENGTH)
    password: str = Field(..., max_length=PASSWORD_MAX_LENGTH)


class AuthResponse(BaseModel):
    token: str
    player: PlayerResponse


@router.post("/register", response_model=AuthResponse, status_code=201)
def register(body: RegisterRequest, db=Depends(get_db)):
    if body.confirm_password is not None and body.confirm_password != body.password:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Passwords do not match")
    player, token = register_player(db, body.username, body.password, body.planet_name)
    return AuthResponse(token=token, player=PlayerResponse.model_validate(player))


@router.post("/login", response_model=AuthResponse)
def login(body: LoginRequest, db=Depends(get_db)):
    player, token = login_player(db, body.username, body.password)
    return AuthResponse(token=token, player=PlayerResponse.model_validate(player))


# Chat accounts (TheConquister37 from the chats): the links, the pending requests made from the chats with
# "/link <username>", and confirm / decline / unlink (api/services/chat_link_service.py).
@router.get("/chat-links")
def chat_links(player=Depends(get_current_player_dep), db: Session = Depends(get_db)):
    from api.services import chat_link_service
    return chat_link_service.links_payload(db, player)


@router.post("/chat-links/requests/{request_id}/confirm")
def confirm_chat_link(request_id: int, player=Depends(get_current_player_dep), db: Session = Depends(get_db)):
    from api.services import chat_link_service
    chat_link_service.confirm_request(db, player, request_id)
    return chat_link_service.links_payload(db, player)


@router.post("/chat-links/requests/{request_id}/decline")
def decline_chat_link(request_id: int, player=Depends(get_current_player_dep), db: Session = Depends(get_db)):
    from api.services import chat_link_service
    chat_link_service.decline_request(db, player, request_id)
    return chat_link_service.links_payload(db, player)


@router.delete("/chat-links/{kind}")
def unlink_chat(kind: str, player=Depends(get_current_player_dep), db: Session = Depends(get_db)):
    from api.services import chat_link_service
    chat_link_service.unlink(db, player, kind)
    return chat_link_service.links_payload(db, player)


@router.get("/me", response_model=PlayerResponse)
def me(player=Depends(get_current_player_dep)):
    return PlayerResponse.model_validate(player)


class ProfileUpdateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    new_password: Optional[str] = Field(default=None, max_length=PASSWORD_MAX_LENGTH)
    # Chosen player color: a 1-based index into the palette, or null to clear (default rotation).
    # Optional and nullable, so "field omitted" (leave as-is) and "field set to null" (clear) are
    # told apart via model_fields_set below.
    color_index: Optional[int] = None


@router.put("/profile", response_model=PlayerResponse)
def update_profile_endpoint(
    body: ProfileUpdateRequest,
    player=Depends(get_current_player_dep),
    db: Session = Depends(get_db),
):
    updated = update_profile(
        db, player, body.new_password or None,
        color_index=body.color_index,
        set_color="color_index" in body.model_fields_set,
    )
    return PlayerResponse.model_validate(updated)
