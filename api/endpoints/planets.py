"""Planet endpoints."""
from fastapi import APIRouter, Depends, HTTPException, Query, status
from typing import Optional

from api.database import get_db
from api.endpoints._deps import (
    delete_or_404, ensure_unique, get_current_player_dep,
    inventory_response, list_response, or_404, require_admin,
)
from api.schemas.planet import PlanetResponse, PlanetCreate, PlanetUpdate, PlanetListResponse
from api.schemas.ship import DetectedShipResponse, DetectedShipListResponse
from api.services.planet_service import (
    get_planet_by_id,
    get_planet_by_name,
    get_planets_by_owner,
    get_all_planets,
    create_planet,
    update_planet,
    delete_planet,
    count_planets,
    planet_detected_ships,
)
from game.graph import neighbors
from sqlalchemy.orm import Session, aliased
from models import PlanetItem, Ship, SpaceNode, NodeConnection

router = APIRouter(prefix="/planets", tags=["planets"])


@router.get("/", response_model=PlanetListResponse)
def list_planets(
    skip: int = Query(0, ge=0),
    limit: int = Query(100, le=10000),
    owner_id: Optional[int] = Query(None),
    db: Session = Depends(get_db),
):
    if owner_id is not None:
        planets = get_planets_by_owner(db, owner_id)
        total = len(planets)
    else:
        planets = get_all_planets(db, skip=skip, limit=limit)
        total = count_planets(db)
    return list_response(PlanetListResponse, "planets", planets, total)


@router.get("/connections")
def graph_connections(db: Session = Depends(get_db)):
    """All graph edges as pairs of (x, y) coordinates for map rendering."""
    NodeA = aliased(SpaceNode)
    NodeB = aliased(SpaceNode)
    rows = (
        db.query(NodeConnection.node_a_id, NodeConnection.node_b_id, NodeA.x, NodeA.y, NodeA.z, NodeB.x, NodeB.y, NodeB.z, NodeConnection.weight)
        .select_from(NodeConnection)
        .join(NodeA, NodeConnection.node_a_id == NodeA.id)
        .join(NodeB, NodeConnection.node_b_id == NodeB.id)
        .all()
    )
    return {"edges": [{"a_id": r[0], "b_id": r[1], "ax": r[2], "ay": r[3], "az": r[4], "bx": r[5], "by": r[6], "bz": r[7], "weight": r[8]} for r in rows]}


@router.get("/by-name/{name}", response_model=PlanetResponse)
def read_planet_by_name(name: str, db: Session = Depends(get_db)):
    return or_404(get_planet_by_name(db, name), "Planet not found")


@router.get("/{planet_id}", response_model=PlanetResponse)
def read_planet(planet_id: int, db: Session = Depends(get_db)):
    return or_404(get_planet_by_id(db, planet_id), "Planet not found")


@router.post("/", response_model=PlanetResponse, status_code=201)
def create_new_planet(planet: PlanetCreate, db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_unique(get_planet_by_name(db, ""), "Planet name already exists")
    return create_planet(db, planet.model_dump())


@router.put("/{planet_id}", response_model=PlanetResponse)
def update_existing_planet(
    planet_id: int,
    planet_update: PlanetUpdate,
    db: Session = Depends(get_db),
    current_player=Depends(get_current_player_dep),
):
    planet = or_404(get_planet_by_id(db, planet_id), "Planet not found")
    if planet.owner_id != current_player.id and not (current_player.is_admin or current_player.is_owner):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not your planet")
    update_data = planet_update.model_dump(exclude_unset=True)
    result = or_404(update_planet(db, planet_id, update_data), "Planet not found")
    if "name" in update_data:
        try:
            from api.sse_bus import broadcast
            broadcast("galaxy_updated", {})
        except Exception:
            pass
    return result


@router.delete("/{planet_id}", status_code=204)
def delete_existing_planet(planet_id: int, db: Session = Depends(get_db), _=Depends(require_admin)):
    delete_or_404(delete_planet(db, planet_id), "Planet not found")
    return None



@router.get("/{planet_id}/inventory")
def planet_inventory(
    planet_id: int,
    db: Session = Depends(get_db),
    current_player=Depends(get_current_player_dep),
):
    planet = or_404(get_planet_by_id(db, planet_id), "Planet not found")
    if planet.owner_id != current_player.id and not (current_player.is_admin or current_player.is_owner):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not your planet")
    return inventory_response(db, PlanetItem, PlanetItem.planet_id, planet_id)


@router.get("/{planet_id}/detected-ships", response_model=DetectedShipListResponse)
def read_planet_detected_ships(
    planet_id: int,
    ship_id: int = Query(...),
    db: Session = Depends(get_db),
    current_player=Depends(get_current_player_dep),
):
    """Co-orbiting ships detected by the planet's sensors. Only the planet owner can query."""
    planet = or_404(get_planet_by_id(db, planet_id), "Planet not found")
    if planet.owner_id != current_player.id and not (current_player.is_admin or current_player.is_owner):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not your planet")
    or_404(db.get(Ship, ship_id), "Ship not found")
    detected = [
        DetectedShipResponse(ship=target, tier=tier)
        for target, tier in planet_detected_ships(db, planet)
    ]
    return DetectedShipListResponse(ships=detected, count=len(detected))


@router.get("/{planet_id}/neighbors")
def read_planet_neighbors(planet_id: int, db: Session = Depends(get_db)):
    """List the SpaceNodes adjacent to this planet in the graph."""
    planet = or_404(get_planet_by_id(db, planet_id), "Planet not found")
    nodes = neighbors(db, planet.node_id)
    return {"nodes": [{"id": n.id, "type": n.type, "name": n.name, "x": n.x, "y": n.y, "z": n.z} for n in nodes]}
