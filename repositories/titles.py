import time

from sqlalchemy.dialects.postgresql import insert

from models import Title, PlayerTitle


def get_or_create_title(db, text: str) -> Title:
    """Return the catalog title with this exact text, creating it if missing (dedup by unique text)."""
    title = db.query(Title).filter(Title.text == text).first()
    if title is None:
        title = Title(text=text, created_at=int(time.time()))
        db.add(title)
        db.flush()   # assign title.id within this transaction
    return title


def list_catalog(db) -> list[Title]:
    """All catalog titles, alphabetical — feeds the owner's 'choose existing' datalist."""
    return db.query(Title).order_by(Title.text.asc()).all()


def assign_title(db, player_id: int, title_id: int) -> None:
    """Give a player a title. Idempotent: re-assigning the same title is a no-op (unique constraint)."""
    stmt = insert(PlayerTitle).values(
        player_id=player_id,
        title_id=title_id,
        obtained_at=int(time.time()),
    ).on_conflict_do_nothing(index_elements=["player_id", "title_id"])
    db.execute(stmt)


def list_player_titles(db, player_id: int) -> list[tuple[PlayerTitle, Title]]:
    """A player's titles (most recently obtained first), each joined to its catalog row."""
    return (
        db.query(PlayerTitle, Title)
        .join(Title, PlayerTitle.title_id == Title.id)
        .filter(PlayerTitle.player_id == player_id)
        .order_by(PlayerTitle.obtained_at.desc())
        .all()
    )


def remove_player_title(db, player_id: int, title_id: int) -> int:
    """Remove a player's title (the catalog entry is left intact). Returns rows deleted."""
    return (
        db.query(PlayerTitle)
        .filter(PlayerTitle.player_id == player_id, PlayerTitle.title_id == title_id)
        .delete(synchronize_session=False)
    )


def delete_title(db, title_id: int) -> int:
    """Delete a catalog title entirely; every player's assignment of it cascades away
    (player_titles.title_id ON DELETE CASCADE). Returns rows deleted."""
    return db.query(Title).filter(Title.id == title_id).delete(synchronize_session=False)
