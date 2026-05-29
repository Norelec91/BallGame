"""Pydantic schemas for Player."""
from pydantic import BaseModel
from typing import Optional

from api.schemas.base import OrmBaseModel


class PlayerBase(BaseModel):
    username: str
    email: Optional[str] = None
    telegram_user_id: Optional[int] = None
    telegram_username: Optional[str] = None
    is_owner: bool = False
    is_admin: bool = False
    debug_mode: bool = False
    ascension: int = 0


class PlayerCreate(PlayerBase):
    pass


class PlayerUpdate(BaseModel):
    username: Optional[str] = None
    telegram_username: Optional[str] = None
    is_owner: Optional[bool] = None
    is_admin: Optional[bool] = None


class PlayerResponse(PlayerBase, OrmBaseModel):
    id: int


class PlayerListResponse(BaseModel):
    players: list[PlayerResponse]
    count: int


class LeaderboardEntry(BaseModel):
    rank: int
    player_id: int
    username: str
    ascension: int = 0


class LeaderboardResponse(BaseModel):
    entries: list[LeaderboardEntry]
