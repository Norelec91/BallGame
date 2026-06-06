"""Funnel event endpoints: client telemetry and the admin funnel report."""
from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field

from api.database import get_db
from api.endpoints._deps import get_current_player_dep, require_admin
from api.schemas.limits import EVENT_TYPE_MAX_LENGTH
from api.services.event_service import funnel_report
from repositories.events import CLIENT_EVENT_TYPES, record_event

router = APIRouter(tags=["events"])


class ClientEventRequest(BaseModel):
    event_type: str = Field(..., max_length=EVENT_TYPE_MAX_LENGTH)


@router.post("/events")
def record_client_event(
    body: ClientEventRequest,
    db=Depends(get_db),
    current_player=Depends(get_current_player_dep),
):
    if body.event_type not in CLIENT_EVENT_TYPES:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Unknown event type")
    record_event(db, current_player.id, body.event_type)
    return {"ok": True}


@router.get("/admin/funnel")
def funnel(db=Depends(get_db), current_player=Depends(require_admin)):
    return {"steps": funnel_report(db)}
