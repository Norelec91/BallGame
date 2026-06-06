"""Pydantic schemas for Item."""
from pydantic import BaseModel, Field
from typing import Optional, List

from api.schemas.base import OrmBaseModel
from api.schemas.limits import ITEM_NAME_MAX_LENGTH, SHORT_CODE_MAX_LENGTH
from .player import PlayerPublicResponse


class ItemBase(BaseModel):
    type: str = Field(..., max_length=SHORT_CODE_MAX_LENGTH)
    ship_slot: Optional[str] = Field(default=None, max_length=SHORT_CODE_MAX_LENGTH)
    name: str = Field(..., max_length=ITEM_NAME_MAX_LENGTH)
    bonus:        int = 0
    bonus_yellow: int = 0
    bonus_orange: int = 0
    bonus_blue:   int = 0
    bonus_green:  int = 0
    exceptional:  bool = False
    cost: int = 0
    owner_id: Optional[int] = None


class ItemCreate(ItemBase):
    pass


class ItemUpdate(BaseModel):
    type: Optional[str] = Field(default=None, max_length=SHORT_CODE_MAX_LENGTH)
    ship_slot: Optional[str] = Field(default=None, max_length=SHORT_CODE_MAX_LENGTH)
    name: Optional[str] = Field(default=None, max_length=ITEM_NAME_MAX_LENGTH)
    bonus: Optional[int] = None
    cost: Optional[int] = None
    owner_id: Optional[int] = None


class ItemResponse(ItemBase, OrmBaseModel):
    id: int
    owner: Optional[PlayerPublicResponse] = None


class ItemListResponse(BaseModel):
    items: List[ItemResponse]
    count: int
