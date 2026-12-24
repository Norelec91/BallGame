"""Player service layer."""
import re
from typing import Optional, List
from sqlalchemy import case, func
from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from game.constants import BALL_LEADERBOARD_POINTS, LEADERBOARD_HIDDEN_PLAYER_IDS
from models import Item, ItemCatalog, Planet, Player, Ship
from api.services import crud
from api.schemas.limits import USERNAME_ALLOWED_PATTERN, USERNAME_MAX_LENGTH


def get_player_by_id(db: Session, player_id: int) -> Optional[Player]:
    return crud.get_by_id(db, Player, player_id)


def get_player_by_username(db: Session, username: str) -> Optional[Player]:
    return crud.get_by_field(db, Player, Player.username, username)


def get_player_by_username_ci(db: Session, username: str) -> Optional[Player]:
    """Case-insensitive lookup: usernames are unique regardless of case (uq_players_username_lower),
    so "giangiui" counts as taken when "Giangiui" exists."""
    return db.query(Player).filter(func.lower(Player.username) == (username or "").lower()).first()


_USERNAME_RE = re.compile(USERNAME_ALLOWED_PATTERN)


def normalize_username(username: Optional[str]) -> str:
    """Trim and validate a username a player chooses (registration, admin create, rename). Raises 400
    when it is empty, too long or uses characters outside USERNAME_ALLOWED_PATTERN."""
    username = (username or "").strip()
    if not username:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Username is required")
    if len(username) > USERNAME_MAX_LENGTH:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"Username must be {USERNAME_MAX_LENGTH} characters or fewer")
    if not _USERNAME_RE.fullmatch(username):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Username can only contain letters, numbers, _ - and .",
        )
    return username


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


def _ball_points_by_owner(db: Session, owner_col, location_join) -> dict[int, int]:
    """Weighted ball total per owner for one kind of location (ship holds or planet deposits): the sum
    of quantity x BALL_LEADERBOARD_POINTS[color] over every ball stack there, players and NPCs alike."""
    points = case(
        *[(ItemCatalog.type == f"balls_{color}", pts) for color, pts in BALL_LEADERBOARD_POINTS.items()],
        else_=0,
    )
    rows = (
        db.query(owner_col, func.sum(Item.quantity * points))
        .select_from(Item)
        .join(ItemCatalog, ItemCatalog.id == Item.catalog_id)
        .join(*location_join)
        .filter(owner_col.isnot(None), ItemCatalog.type.like("balls_%"))
        .group_by(owner_col)
        .all()
    )
    return {owner_id: int(total or 0) for owner_id, total in rows}


def leaderboard(db: Session, limit: int) -> dict:
    """The rankings, with the three leaderboard metrics for each: ascension, planets owned now, and
    weighted ball points (ship holds + owned planets).

    `entries` is every real player (positive ids), ordered and ranked by ascension; the client re-sorts
    for the other two. `npcs` is every NPC (negative ids) except LEADERBOARD_HIDDEN_PLAYER_IDS, unranked:
    the client lists them after the ranked players. Aggregated in three grouped queries rather than per
    player."""
    players = (
        db.query(Player)
        .filter(Player.id > 0)
        .order_by(Player.ascension.desc(), Player.id)
        .limit(limit)
        .all()
    )
    npcs = (
        db.query(Player)
        .filter(Player.id < 0, Player.id.notin_(list(LEADERBOARD_HIDDEN_PLAYER_IDS)))
        .order_by(Player.id.desc())
        .all()
    )
    planets = dict(
        db.query(Planet.owner_id, func.count(Planet.id))
        .filter(Planet.owner_id.isnot(None))
        .group_by(Planet.owner_id)
        .all()
    )
    in_holds = _ball_points_by_owner(db, Ship.owner_id, (Ship, Ship.id == Item.ship_id))
    on_planets = _ball_points_by_owner(db, Planet.owner_id, (Planet, Planet.id == Item.planet_id))

    def metrics(p: Player) -> dict:
        return {
            "player_id": p.id,
            "username": p.username,
            "ascension": p.ascension or 0,
            "planets": int(planets.get(p.id, 0)),
            "ball_points": in_holds.get(p.id, 0) + on_planets.get(p.id, 0),
        }

    return {
        "entries": [{"rank": i + 1, **metrics(p)} for i, p in enumerate(players)],
        "npcs": [metrics(p) for p in npcs],
    }
