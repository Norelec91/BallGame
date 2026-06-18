"""Player title actions: the shared catalog + per-player assignments. Thin — the owner authorization
lives in the endpoints; here we just touch the DB and return DTOs."""
import time

from repositories.titles import (
    get_or_create_title,
    list_catalog,
    assign_title,
    list_player_titles,
    remove_player_title,
    delete_title as _delete_title,
)
from api.schemas.titles import TitleResponse, PlayerTitleResponse


def catalog(db) -> list[TitleResponse]:
    return [TitleResponse.model_validate(t) for t in list_catalog(db)]


def player_titles(db, player_id: int) -> list[PlayerTitleResponse]:
    return [
        PlayerTitleResponse(title_id=t.id, text=t.text, created_at=t.created_at, obtained_at=pt.obtained_at)
        for (pt, t) in list_player_titles(db, player_id)
    ]


def assign(db, player_id: int, text: str) -> PlayerTitleResponse:
    title = get_or_create_title(db, text.strip())
    assign_title(db, player_id, title.id)
    return PlayerTitleResponse(title_id=title.id, text=title.text, created_at=title.created_at, obtained_at=int(time.time()))


def remove(db, player_id: int, title_id: int) -> int:
    return remove_player_title(db, player_id, title_id)


def delete_catalog_title(db, title_id: int) -> int:
    """Delete a title from the catalog (and from everyone holding it, via FK cascade)."""
    return _delete_title(db, title_id)
