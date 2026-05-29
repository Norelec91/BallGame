"""Player service layer."""
from typing import Optional, List
from sqlalchemy.orm import Session

from models import Player
from api.services import crud


def get_player_by_id(db: Session, player_id: int) -> Optional[Player]:
    return crud.get_by_id(db, Player, player_id)


def get_player_by_username(db: Session, username: str) -> Optional[Player]:
    return crud.get_by_field(db, Player, Player.username, username)


def get_all_players(db: Session, skip: int = 0, limit: int = 100) -> List[Player]:
    return crud.get_all(db, Player, skip=skip, limit=limit)


def create_player(db: Session, player_data: dict) -> Player:
    return crud.create(db, Player, player_data)


def update_player(db: Session, player_id: int, update_data: dict) -> Optional[Player]:
    return crud.update(db, Player, player_id, update_data)


def delete_player(db: Session, player_id: int) -> bool:
    return crud.delete(db, Player, player_id)


def count_players(db: Session) -> int:
    return crud.count(db, Player)
