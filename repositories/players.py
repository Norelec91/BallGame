from typing import Optional

from models import Player


def player_by_id(db, uid: int) -> Optional[Player]:
    return db.query(Player).filter(Player.id == uid).first()
