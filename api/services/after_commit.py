"""Post-commit side effect queue for database-backed actions."""
import logging
from collections.abc import Callable
from typing import Any

logger = logging.getLogger(__name__)

_CALLBACKS_KEY = "after_commit_callbacks"


def enqueue_after_commit(db: Any, callback: Callable[[], None]) -> None:
    """Run callback after the surrounding DB transaction commits."""
    if db is None:
        _run_callback(callback)
        return
    db.info.setdefault(_CALLBACKS_KEY, []).append(callback)


def publish_after_commit(db: Any, player_id: int, event_type: str, data: Any) -> None:
    def _publish() -> None:
        from api.sse_bus import publish

        publish(player_id, event_type, data)

    enqueue_after_commit(db, _publish)


def broadcast_after_commit(db: Any, event_type: str, data: Any) -> None:
    def _broadcast() -> None:
        from api.sse_bus import broadcast

        broadcast(event_type, data)

    enqueue_after_commit(db, _broadcast)


def run_after_commit(db: Any) -> None:
    callbacks = db.info.pop(_CALLBACKS_KEY, [])
    for callback in callbacks:
        _run_callback(callback)


def clear_after_commit(db: Any) -> None:
    db.info.pop(_CALLBACKS_KEY, None)


def _run_callback(callback: Callable[[], None]) -> None:
    try:
        callback()
    except Exception:
        logger.exception("After-commit callback failed")
