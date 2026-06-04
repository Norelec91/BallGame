"""Pydantic schemas for Player."""
from pydantic import BaseModel, computed_field
from typing import Optional

from api.schemas.base import OrmBaseModel
from game.protection import is_novice_protected


class PlayerBase(BaseModel):
    username: str
    email: Optional[str] = None
    telegram_user_id: Optional[int] = None
    telegram_username: Optional[str] = None
    is_owner: bool = False
    is_admin: bool = False
    debug_mode: bool = False
    ascension: int = 0
    combat_unlocked: bool = False
    onboarding_version: int = 1
    onboarding_home_complete: bool = False
    onboarding_cargo_complete: bool = False
    onboarding_voyage_complete: bool = False
    onboarding_colony_complete: bool = False
    onboarding_completed_at: Optional[int] = None


class PlayerCreate(PlayerBase):
    pass


class PlayerUpdate(BaseModel):
    username: Optional[str] = None
    telegram_username: Optional[str] = None
    is_owner: Optional[bool] = None
    is_admin: Optional[bool] = None


class PlayerResponse(PlayerBase, OrmBaseModel):
    id: int

    @computed_field
    @property
    def novice_protected(self) -> bool:
        """True while this player is shielded from PvP (low ascension, not yet aggressive)."""
        return is_novice_protected(self)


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
