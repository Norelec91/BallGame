"""Pydantic schemas for Player."""
from pydantic import BaseModel, ConfigDict, Field, computed_field
from typing import Optional

from api.schemas.base import OrmBaseModel
from api.schemas.limits import USERNAME_MAX_LENGTH
from game.protection import is_novice_protected


class PlayerBase(BaseModel):
    username: str = Field(..., max_length=USERNAME_MAX_LENGTH)
    telegram_user_id: Optional[int] = None
    telegram_username: Optional[str] = Field(default=None, max_length=USERNAME_MAX_LENGTH)
    is_admin: bool = False
    ascension: int = 0
    doronzo_planets_conquered: int = 0
    combat_unlocked: bool = False
    onboarding_version: int = 1
    onboarding_home_complete: bool = False
    onboarding_cargo_complete: bool = False
    onboarding_voyage_complete: bool = False
    onboarding_claim_complete: bool = False
    onboarding_completed_at: Optional[int] = None
    color_index: Optional[int] = None


class PlayerCreate(PlayerBase):
    model_config = ConfigDict(extra="forbid")


class PlayerUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    username: Optional[str] = Field(default=None, max_length=USERNAME_MAX_LENGTH)
    telegram_username: Optional[str] = Field(default=None, max_length=USERNAME_MAX_LENGTH)
    is_admin: Optional[bool] = None
    color_index: Optional[int] = None


class PlayerPublicResponse(OrmBaseModel):
    id: int
    username: str = Field(..., max_length=USERNAME_MAX_LENGTH)
    ascension: int = 0
    doronzo_planets_conquered: int = 0
    combat_unlocked: bool = Field(default=False, exclude=True)
    color_index: Optional[int] = None

    @computed_field
    @property
    def novice_protected(self) -> bool:
        """True while this player is shielded from PvP."""
        return is_novice_protected(self)


class PlayerResponse(PlayerBase, OrmBaseModel):
    id: int
    is_owner: bool = False   # game owner (super-admin); response-only, never accepted on create/update

    @computed_field
    @property
    def novice_protected(self) -> bool:
        """True while this player is shielded from PvP (low ascension, not yet aggressive)."""
        return is_novice_protected(self)


class PlayerListResponse(BaseModel):
    players: list[PlayerPublicResponse]
    count: int


class LeaderboardEntry(BaseModel):
    rank: int
    player_id: int
    username: str = Field(..., max_length=USERNAME_MAX_LENGTH)
    ascension: int = 0
    doronzo_planets_conquered: int = 0


class LeaderboardResponse(BaseModel):
    entries: list[LeaderboardEntry]


class NpcRelationshipResponse(BaseModel):
    key: str
    npc_id: int
    name: str
    value: int     # effective standing in [-100, 100]
    hostile: bool  # True while the NPC may raid this player (value <= 0)


class NpcRelationshipsResponse(BaseModel):
    relationships: list[NpcRelationshipResponse]
