"""Space node endpoints."""
from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from api.database import get_db
from api.endpoints._deps import get_current_player_dep
from api.services.planet_service import visible_nodes
from api.services.tutorial_colony_service import ensure_tutorial_colony_planet

router = APIRouter(prefix="/nodes", tags=["nodes"])


@router.get("/")
def list_nodes(db: Session = Depends(get_db), current_player=Depends(get_current_player_dep)):
    """Visible space nodes for map rendering."""
    ensure_tutorial_colony_planet(db, current_player)
    nodes = visible_nodes(db, current_player)
    return {"nodes": [{"id": n.id, "type": n.type, "x": n.x, "y": n.y, "z": n.z, "name": n.name} for n in nodes]}
