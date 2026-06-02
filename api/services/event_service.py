"""Funnel analytics over the events table."""
from sqlalchemy import func

from models import Event
from repositories.events import FUNNEL_STEPS


def funnel_report(db) -> list[dict]:
    """Return ordered funnel steps with the number of players who reached each.

    Because events are first-occurrence-only (one row per player per step), the
    player count for a step is just the row count for that event_type. Each step
    also reports drop_from_prev: players lost relative to the previous step.
    """
    rows = (
        db.query(Event.event_type, func.count(Event.id))
        .group_by(Event.event_type)
        .all()
    )
    counts = {event_type: count for event_type, count in rows}

    report = []
    prev = None
    for step in FUNNEL_STEPS:
        players = counts.get(step, 0)
        drop_from_prev = max(0, prev - players) if prev is not None else 0
        report.append({
            "step": step,
            "players": players,
            "drop_from_prev": drop_from_prev,
        })
        prev = players
    return report
