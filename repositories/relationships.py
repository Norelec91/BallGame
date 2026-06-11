"""Database primitives for player<->NPC relationship standings (table player_npc_relationships).

Pure persistence: the per-(player, npc) stored base value. A missing row means "still at the NPC's
base" (game/relationships reads None that way), so get_value returns None rather than seeding."""
import time

from sqlalchemy.dialects.postgresql import insert

from models import PlayerNpcRelationship


def get_value(db, player_id: int, npc_id: int) -> int | None:
    """The stored base standing for (player, npc), or None when no row exists yet."""
    return (
        db.query(PlayerNpcRelationship.value)
        .filter(
            PlayerNpcRelationship.player_id == player_id,
            PlayerNpcRelationship.npc_id == npc_id,
        )
        .scalar()
    )


def load_values_for_npc(db, npc_id: int) -> dict[int, int]:
    """Every stored standing for one NPC as {player_id: value} — one query for the offensive batch."""
    rows = (
        db.query(PlayerNpcRelationship.player_id, PlayerNpcRelationship.value)
        .filter(PlayerNpcRelationship.npc_id == npc_id)
        .all()
    )
    return {pid: val for pid, val in rows}


def upsert_value(db, player_id: int, npc_id: int, value: int, now: int | None = None) -> None:
    """Set the stored base standing for (player, npc), inserting or updating the single row."""
    now = int(now if now is not None else time.time())
    stmt = insert(PlayerNpcRelationship).values(
        player_id=player_id, npc_id=npc_id, value=value, updated_at=now,
    ).on_conflict_do_update(
        index_elements=["player_id", "npc_id"],
        set_={"value": value, "updated_at": now},
    )
    db.execute(stmt)
