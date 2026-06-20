"""Notification endpoints."""
import asyncio
import json
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from api.database import get_db
from api.endpoints._deps import get_current_player_dep
from api.schemas.limits import FCM_TOKEN_MAX_LENGTH
from api.schemas.notification import NotificationListResponse, NotificationResponse
from api.services.notification_service import (
    get_notifications,
    mark_all_read,
    unread_count,
)
from repositories.fcm_tokens import save_token

router = APIRouter(tags=["notifications"])


def _require_self_or_admin(player_id: int, current_player):
    if current_player.id != player_id and not (current_player.is_admin or current_player.is_owner):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not authorized")


@router.get("/players/{player_id}/notifications", response_model=NotificationListResponse)
def list_notifications(
    player_id: int,
    unread_only: bool = Query(False),
    db=Depends(get_db),
    current_player=Depends(get_current_player_dep),
):
    _require_self_or_admin(player_id, current_player)
    items = get_notifications(db, player_id, unread_only=unread_only)
    return NotificationListResponse(
        notifications=[NotificationResponse.model_validate(n) for n in items],
        count=len(items),
    )


@router.post("/players/{player_id}/notifications/mark-read")
def mark_read(player_id: int, db=Depends(get_db), current_player=Depends(get_current_player_dep)):
    _require_self_or_admin(player_id, current_player)
    updated = mark_all_read(db, player_id)
    return {"marked_read": updated}


@router.get("/players/{player_id}/notifications/stream")
async def notification_stream(player_id: int, token: Optional[str] = Query(None)):
    """Server-Sent Events stream: pushes planet/ship/notification events via in-memory bus."""
    from database import get_db as db_session
    from api.services.auth_service import get_current_player

    if not token:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Not authenticated")
    with db_session() as db:
        player = get_current_player(db, token)
        requester_id = player.id
        can_view_all = bool(player.is_admin or player.is_owner)
    if requester_id != player_id and not can_view_all:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not authorized")

    async def event_generator():
        from database import get_db as db_session
        from api import sse_bus

        # Send initial unread count on connect
        with db_session() as db:
            count = unread_count(db, player_id)
        yield f"data: {json.dumps({'unread_count': count})}\n\n"

        q = sse_bus.subscribe(player_id)
        try:
            while True:
                try:
                    event = await asyncio.wait_for(q.get(), timeout=30)
                    event_type = event["type"]
                    data = event["data"]
                    yield f"event: {event_type}\ndata: {json.dumps(data)}\n\n"
                except asyncio.TimeoutError:
                    # Named liveness event (not an SSE comment): EventSource ignores `:` comments, so the
                    # client can't observe them — a named ping lets it run a stall watchdog and reconnect
                    # when a silently-dead connection (proxy/mobile half-open) stops sending.
                    yield "event: ping\ndata: {}\n\n"
        except (asyncio.CancelledError, GeneratorExit):
            pass
        finally:
            sse_bus.unsubscribe(player_id, q)

    return StreamingResponse(event_generator(), media_type="text/event-stream")


class FcmTokenRequest(BaseModel):
    token: str = Field(..., max_length=FCM_TOKEN_MAX_LENGTH)


@router.post("/players/{player_id}/fcm-token", status_code=204)
def register_fcm_token(
    player_id: int,
    body: FcmTokenRequest,
    db=Depends(get_db),
    current_player=Depends(get_current_player_dep),
):
    _require_self_or_admin(player_id, current_player)
    save_token(db, player_id, body.token)
