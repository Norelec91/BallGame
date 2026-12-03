import time

from sqlalchemy.dialects.postgresql import insert

from models import Event

# Ordered funnel steps used by the report.
FUNNEL_STEPS = [
    "register",
    "objective_cta",
    "first_terraform",
    "first_cargo_load",
    "first_move",
    "first_module_upgrade",
    "first_combat",
]

# Event types the frontend is allowed to self-report via POST /events.
CLIENT_EVENT_TYPES = {"objective_cta"}


def record_event(db, player_id: int, event_type: str, data: str | None = None) -> None:
    """Record a player's FIRST occurrence of event_type. Idempotent, best-effort.

    Uses ON CONFLICT DO NOTHING so duplicates (and instrumentation in general)
    never raise and never break the caller's transaction or game action.
    """
    stmt = insert(Event).values(
        player_id=player_id,
        event_type=event_type,
        data=data,
        created_at=int(time.time()),
    ).on_conflict_do_nothing(index_elements=["player_id", "event_type"])
    db.execute(stmt)
