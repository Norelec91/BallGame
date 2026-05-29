import time
from typing import List

from models import FcmToken


def save_token(db, player_id: int, token: str) -> None:
    existing = db.query(FcmToken).filter_by(token=token).first()
    if existing:
        existing.player_id = player_id
    else:
        db.add(FcmToken(player_id=player_id, token=token, created_at=int(time.time())))


def get_tokens(db, player_id: int) -> List[FcmToken]:
    return db.query(FcmToken).filter_by(player_id=player_id).all()


def delete_token(db, token: str) -> None:
    db.query(FcmToken).filter_by(token=token).delete()
