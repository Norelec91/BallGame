"""Space node endpoints."""
from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from api.database import get_db
from api.endpoints._deps import get_current_player_dep
from api.services.planet_service import galaxy_bounds, map_nodes

router = APIRouter(prefix="/nodes", tags=["nodes"])


@router.get("/")
def list_nodes(
    db: Session = Depends(get_db),
    current_player=Depends(get_current_player_dep),
):
    """All nodes for map rendering (full topology). `bounds` is the full galaxy extent so the client
    can fit()/frame the whole galaxy."""
    nodes = map_nodes(db, current_player)
    return {
        "nodes": [{"id": n.id, "type": n.type, "name": n.name} for n in nodes],
        "bounds": galaxy_bounds(db, current_player),
    }
