"""Pydantic schemas for player titles."""
from pydantic import BaseModel, Field

from api.schemas.base import OrmBaseModel


class TitleResponse(OrmBaseModel):
    """A catalog title (the owner's 'choose existing' list)."""
    id: int
    text: str
    created_at: int


class PlayerTitleResponse(BaseModel):
    """A title held by a player, as shown on the profile."""
    title_id: int
    text: str
    created_at: int    # when the title was created in the catalog
    obtained_at: int   # when this player earned it


class AssignTitleRequest(BaseModel):
    """Assign a title by text — the server creates the catalog entry if it doesn't exist yet."""
    text: str = Field(min_length=1, max_length=255)
