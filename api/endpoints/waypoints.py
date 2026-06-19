"""Player waypoint endpoints — the saved jump destinations. Per-ship actions (save-waypoint, jump,
jump/cancel) live under /ships/{id}/... (api/endpoints/ship_actions.py)."""
from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from api.database import get_db
from api.endpoints._deps import get_current_player_dep
from api.schemas.waypoints import WaypointResponse
from api.services import jump_service

router = APIRouter(prefix="/waypoints", tags=["waypoints"])


@router.get("", response_model=list[WaypointResponse])
def list_waypoints(db: Session = Depends(get_db), current_player=Depends(get_current_player_dep)):
    """The current player's waypoints: the virtual defaults ('Home' + owner capital) then saved ones."""
    return jump_service.list_waypoints(db, current_player.id)


@router.delete("/{waypoint_id}", status_code=204)
def delete_waypoint(waypoint_id: int, db: Session = Depends(get_db), current_player=Depends(get_current_player_dep)):
    """Delete one of the current player's saved waypoints (defaults cannot be deleted)."""
    jump_service.delete_waypoint(db, current_player.id, waypoint_id)
    return None
