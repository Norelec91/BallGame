"""Per-player rate limiting for mutating action endpoints.

The webapp self-throttles to ~1 request/second, but a client can bypass that, so
the server enforces an authoritative limit. The app runs as a single Uvicorn
process (see CLAUDE.md), so an in-memory token bucket per player is sufficient —
there is no cross-process state to share. Action endpoints are sync handlers and
run in a threadpool, so bucket access is guarded by a lock.

The limits are deliberately generous: normal play (the client spaces mutations
~1/s apart) never trips them; they exist to stop a raw-API flood.
"""
import threading
import time

from fastapi import Depends, HTTPException, Request, status

from api.endpoints._deps import get_current_player_dep

ACTION_RATE_BURST = 10             # max tokens a player can bank (burst size)
ACTION_RATE_REFILL_PER_SEC = 5.0   # sustained mutating requests/second per player

_READ_METHODS = {"GET", "HEAD", "OPTIONS"}
_lock = threading.Lock()
_buckets: dict[int, tuple[float, float]] = {}  # player_id -> (tokens, last_refill_monotonic)


def _consume(player_id: int) -> float:
    """Take one token for the player. Returns 0.0 if allowed, else seconds to wait."""
    now = time.monotonic()
    with _lock:
        tokens, last = _buckets.get(player_id, (float(ACTION_RATE_BURST), now))
        tokens = min(ACTION_RATE_BURST, tokens + (now - last) * ACTION_RATE_REFILL_PER_SEC)
        if tokens >= 1.0:
            _buckets[player_id] = (tokens - 1.0, now)
            return 0.0
        _buckets[player_id] = (tokens, now)
        return (1.0 - tokens) / ACTION_RATE_REFILL_PER_SEC


def action_rate_limit(request: Request, current_player=Depends(get_current_player_dep)):
    """Router dependency: token-bucket limit on mutating requests, per player.

    Reads pass through untouched; only POST/PUT/PATCH/DELETE consume a token.
    """
    if request.method in _READ_METHODS:
        return
    retry_after = _consume(current_player.id)
    if retry_after > 0:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many actions — slow down a moment.",
            headers={"Retry-After": str(max(1, round(retry_after)))},
        )
