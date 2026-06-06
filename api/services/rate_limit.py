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
AUTH_RATE_BURST = 8                # max login/register attempts per client/path
AUTH_RATE_REFILL_PER_SEC = 0.1     # sustained auth attempts/second per client/path

_READ_METHODS = {"GET", "HEAD", "OPTIONS"}
_lock = threading.Lock()
_buckets: dict[int, tuple[float, float]] = {}  # player_id -> (tokens, last_refill_monotonic)
_auth_buckets: dict[str, tuple[float, float]] = {}  # client/path -> (tokens, last_refill_monotonic)


def _consume_bucket(buckets: dict, key, burst: int, refill_per_sec: float) -> float:
    """Take one token from a bucket. Returns 0.0 if allowed, else seconds to wait."""
    now = time.monotonic()
    with _lock:
        tokens, last = buckets.get(key, (float(burst), now))
        tokens = min(burst, tokens + (now - last) * refill_per_sec)
        if tokens >= 1.0:
            buckets[key] = (tokens - 1.0, now)
            return 0.0
        buckets[key] = (tokens, now)
        return (1.0 - tokens) / refill_per_sec


def _consume(player_id: int) -> float:
    """Take one token for the player. Returns 0.0 if allowed, else seconds to wait."""
    return _consume_bucket(_buckets, player_id, ACTION_RATE_BURST, ACTION_RATE_REFILL_PER_SEC)


def _client_path_key(request: Request) -> str:
    client = request.client.host if request.client else "unknown"
    return f"{client}:{request.url.path}"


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


def auth_rate_limit(request: Request):
    """Token-bucket limit for unauthenticated auth mutations, keyed by client/path."""
    if request.method in _READ_METHODS:
        return
    retry_after = _consume_bucket(
        _auth_buckets,
        _client_path_key(request),
        AUTH_RATE_BURST,
        AUTH_RATE_REFILL_PER_SEC,
    )
    if retry_after > 0:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many authentication attempts - slow down a moment.",
            headers={"Retry-After": str(max(1, round(retry_after)))},
        )
