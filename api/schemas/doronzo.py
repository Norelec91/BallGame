"""Pydantic schemas for Doronzo campaign state."""
from typing import Optional

from pydantic import BaseModel, Field

from api.schemas.limits import USERNAME_MAX_LENGTH


class DoronzoStatusResponse(BaseModel):
    last_conqueror_id: Optional[int] = None
    last_conqueror_username: Optional[str] = Field(default=None, max_length=USERNAME_MAX_LENGTH)
    last_planet_id: Optional[int] = None
    last_conquest_at: Optional[int] = None
