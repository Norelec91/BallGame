"""In-memory pub/sub bus for SSE push events.

Thread-safe: publish() can be called from sync worker threads (tick service).
"""
import asyncio
import threading
from collections import defaultdict

_loop: asyncio.AbstractEventLoop | None = None
_queues: dict[int, set] = defaultdict(set)
_lock = threading.RLock()


def set_loop(loop: asyncio.AbstractEventLoop) -> None:
    global _loop
    with _lock:
        _loop = loop


def subscribe(player_id: int) -> asyncio.Queue:
    q: asyncio.Queue = asyncio.Queue(maxsize=50)
    with _lock:
        _queues[player_id].add(q)
    return q


def unsubscribe(player_id: int, q: asyncio.Queue) -> None:
    with _lock:
        _queues[player_id].discard(q)
        if not _queues[player_id]:
            _queues.pop(player_id, None)


def publish(player_id: int, event_type: str, data: dict) -> None:
    """Thread-safe: safe to call from sync threads (tick service)."""
    with _lock:
        loop = _loop
        queues = list(_queues.get(player_id, ()))
    if loop is None or not queues:
        return
    payload = {"type": event_type, "data": data}
    for q in queues:
        loop.call_soon_threadsafe(_safe_put, q, payload)


def broadcast(event_type: str, data: dict) -> None:
    """Publish to all connected players. Thread-safe."""
    with _lock:
        loop = _loop
        queues = [q for qs in _queues.values() for q in qs]
    if loop is None:
        return
    payload = {"type": event_type, "data": data}
    for q in queues:
        loop.call_soon_threadsafe(_safe_put, q, payload)


def _safe_put(q: asyncio.Queue, item: dict) -> None:
    try:
        q.put_nowait(item)
    except asyncio.QueueFull:
        pass  # drop if client is too slow
