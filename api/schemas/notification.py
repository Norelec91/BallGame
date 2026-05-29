"""Pydantic schemas for Notification."""
from pydantic import BaseModel
from typing import List

from api.schemas.base import OrmBaseModel


class NotificationResponse(OrmBaseModel):
    id: int
    player_id: int
    text: str
    read: bool
    created_at: int


class NotificationListResponse(BaseModel):
    notifications: List[NotificationResponse]
    count: int
