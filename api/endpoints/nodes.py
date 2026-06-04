"""Space node endpoints."""
from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from api.database import get_db
from api.endpoints._deps import get_current_player_dep
from api.services.planet_service import map_nodes
from api.services.tutorial_colony_service import ensure_tutorial_colony_planet

router = APIRouter(prefix="/nodes", tags=["nodes"])


@router.get("/")
def list_nodes(db: Session = Depends(get_db), current_player=Depends(get_current_player_dep)):
    """Nodes for map rendering: visible nodes plus the endpoints needed to anchor edges that
    cross a hidden node, so the drawn map stays connected."""
    ensure_tutorial_colony_planet(db, current_player)
    nodes = map_nodes(db, current_player)
    return {"nodes": [{"id": n.id, "type": n.type, "name": n.name, "cluster": n.cluster} for n in nodes]}
