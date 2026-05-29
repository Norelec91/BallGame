"""Notification service."""
from typing import List

from models import Notification


def get_notifications(db, player_id: int, unread_only: bool = False) -> List[Notification]:
    q = db.query(Notification).filter(Notification.player_id == player_id)
    if unread_only:
        q = q.filter(Notification.read == False)
    return q.order_by(Notification.created_at.desc()).limit(50).all()


def mark_all_read(db, player_id: int) -> int:
    updated = (
        db.query(Notification)
        .filter(Notification.player_id == player_id, Notification.read == False)
        .update({"read": True})
    )
    return updated


def unread_count(db, player_id: int) -> int:
    return db.query(Notification).filter(
        Notification.player_id == player_id,
        Notification.read == False,
    ).count()


