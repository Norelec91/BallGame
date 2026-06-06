"""Pydantic schemas for Item."""
from pydantic import BaseModel
from typing import Optional, List

from api.schemas.base import OrmBaseModel
from .player import PlayerPublicResponse


class ItemBase(BaseModel):
    type: str
    ship_slot: Optional[str] = None
    name: str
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
    type: Optional[str] = None
    ship_slot: Optional[str] = None
    name: Optional[str] = None
    bonus: Optional[int] = None
    cost: Optional[int] = None
    owner_id: Optional[int] = None


class ItemResponse(ItemBase, OrmBaseModel):
    id: int
    owner: Optional[PlayerPublicResponse] = None


class ItemListResponse(BaseModel):
    items: List[ItemResponse]
    count: int
