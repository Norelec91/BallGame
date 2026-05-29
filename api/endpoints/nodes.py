"""Space node endpoints."""
from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from api.database import get_db
from models import SpaceNode

router = APIRouter(prefix="/nodes", tags=["nodes"])


@router.get("/")
def list_nodes(db: Session = Depends(get_db)):
    """All space nodes for map rendering."""
    nodes = db.query(SpaceNode).all()
    return {"nodes": [{"id": n.id, "type": n.type, "x": n.x, "y": n.y, "z": n.z, "name": n.name} for n in nodes]}
