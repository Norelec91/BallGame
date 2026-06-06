"""Auth endpoints: register, login, and profile update."""
from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, ConfigDict
from typing import Optional

from api.database import get_db
from api.endpoints._deps import get_current_player_dep
from api.schemas.player import PlayerResponse
from api.services.auth_service import login_player, register_player, update_profile
from sqlalchemy.orm import Session

router = APIRouter(prefix="/auth", tags=["auth"])


class RegisterRequest(BaseModel):
    username: str
    password: str
    confirm_password: Optional[str] = None
    planet_name: str
    email: Optional[str] = None


class LoginRequest(BaseModel):
    username: Optional[str] = None
    email: Optional[str] = None
    password: str


class AuthResponse(BaseModel):
    token: str
    player: PlayerResponse


@router.post("/register", response_model=AuthResponse, status_code=201)
def register(body: RegisterRequest, db=Depends(get_db)):
    if body.confirm_password is not None and body.confirm_password != body.password:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Passwords do not match")
    player, token = register_player(db, body.username, body.password, body.planet_name, email=body.email)
    return AuthResponse(token=token, player=PlayerResponse.model_validate(player))


@router.post("/login", response_model=AuthResponse)
def login(body: LoginRequest, db=Depends(get_db)):
    player, token = login_player(db, body.username or body.email, body.password)
    return AuthResponse(token=token, player=PlayerResponse.model_validate(player))


@router.get("/me", response_model=PlayerResponse)
def me(player=Depends(get_current_player_dep)):
    return PlayerResponse.model_validate(player)


class ProfileUpdateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    new_email: Optional[str] = None
    new_password: Optional[str] = None


@router.put("/profile", response_model=PlayerResponse)
def update_profile_endpoint(
    body: ProfileUpdateRequest,
    player=Depends(get_current_player_dep),
    db: Session = Depends(get_db),
):
    updated = update_profile(db, player, body.new_email or None, body.new_password or None)
    return PlayerResponse.model_validate(updated)
