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
    combat_unlocked: bool = False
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
    combat_unlocked: bool = Field(default=False, exclude=True)
    color_index: Optional[int] = None
    faction_id: Optional[int] = None
    faction_name: Optional[str] = None
    faction_tag: Optional[str] = None

    @computed_field
    @property
    def novice_protected(self) -> bool:
        """True while this player is shielded from PvP."""
        return is_novice_protected(self)


class PlayerResponse(PlayerBase, OrmBaseModel):
    id: int
    is_owner: bool = False   # game owner (super-admin); response-only, never accepted on create/update
    irc_nick: Optional[str] = None   # linked IRC nick (api/services/chat_link_service.py); response-only

    @computed_field
    @property
    def novice_protected(self) -> bool:
        """True while this player is shielded from PvP (low ascension, not yet aggressive)."""
        return is_novice_protected(self)


class PlayerListResponse(BaseModel):
    players: list[PlayerPublicResponse]
    count: int


class LeaderboardEntry(BaseModel):
    rank: int                # by ascension (the default ranking); the client re-ranks per metric
    player_id: int
    username: str = Field(..., max_length=USERNAME_MAX_LENGTH)
    ascension: int = 0
    planets: int = 0         # planets owned right now
    ball_points: int = 0     # balls in ship holds + on owned planets, weighted by BALL_LEADERBOARD_POINTS


class LeaderboardNpcEntry(BaseModel):
    """An NPC on the rankings: the same metrics as a player, listed after the ranked players, unranked."""
    player_id: int           # negative: NPCs live in the negative id space
    username: str = Field(..., max_length=USERNAME_MAX_LENGTH)
    ascension: int = 0
    planets: int = 0
    ball_points: int = 0


class LeaderboardResponse(BaseModel):
    entries: list[LeaderboardEntry]
    npcs: list[LeaderboardNpcEntry] = []


class NpcRelationshipResponse(BaseModel):
    key: str
    npc_id: int
    name: str
    value: int     # effective standing in [-100, 100]
    hostile: bool  # True while the NPC may raid this player (value <= 0)


class NpcRelationshipsResponse(BaseModel):
    relationships: list[NpcRelationshipResponse]
