"""Planet endpoints."""
from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from typing import Optional

from api.database import get_db
from api.endpoints._deps import (
    delete_or_404, ensure_unique, get_current_player_dep,
    inventory_response, list_response, or_404, require_admin,
)
from api.schemas.planet import (
    PlanetResponse, PlanetCreate, PlanetUpdate, PlanetListResponse, MapPlanetListResponse,
)
from api.schemas.ship import DetectedShipResponse, DetectedShipListResponse
from api.services.planet_service import (
    get_planet_by_id,
    get_planet_by_name,
    get_visible_planet_by_id,
    get_visible_planet_by_name,
    get_visible_planets,
    get_visible_planets_by_owner,
    count_visible_planets,
    visible_node_ids,
    map_edges,
    create_planet,
    update_planet,
    delete_planet,
    planet_detected_ships,
)
from api.services.mining_service import apply_planet_mining
from api.services.heightmap_service import get_heightmap_png
from api.services.tutorial_colony_service import ensure_tutorial_colony_planet
from game.graph import neighbors
from sqlalchemy.orm import Session
from models import Item, Ship

router = APIRouter(prefix="/planets", tags=["planets"])


# Per-planet terrain height map (equirectangular PNG, 16-bit height packed into R/G). Unauthenticated so
# the webapp's THREE.TextureLoader can fetch it directly; it's a pure procedural function of the id (no DB,
# nothing sensitive) and is heavily cacheable. The 3D globe displaces itself from this map.
@router.get("/{planet_id}/heightmap.png")
def planet_heightmap(planet_id: int):
    data = get_heightmap_png(planet_id)
    return Response(
        content=data,
        media_type="image/png",
        headers={"Cache-Control": "public, max-age=31536000, immutable"},
    )


@router.get("/", response_model=PlanetListResponse)
def list_planets(
    skip: int = Query(0, ge=0),
    limit: int = Query(10000, le=10000),
    owner_id: Optional[int] = Query(None),
    db: Session = Depends(get_db),
    current_player=Depends(get_current_player_dep),
):
    ensure_tutorial_colony_planet(db, current_player)
    if owner_id is not None:
        planets = get_visible_planets_by_owner(db, owner_id, current_player)
        total = len(planets)
    else:
        planets = get_visible_planets(db, current_player, skip=skip, limit=limit)
        total = count_visible_planets(db, current_player)
    return list_response(PlanetListResponse, "planets", planets, total)


@router.get("/connections")
def graph_connections(db: Session = Depends(get_db), current_player=Depends(get_current_player_dep)):
    """Graph edges (node id pairs + weight) for client-side map layout: any edge with at
    least one visible endpoint, so hidden tutorial colonies don't fragment the drawn map."""
    ensure_tutorial_colony_planet(db, current_player)
    rows = map_edges(db, current_player)
    return {"edges": [{"a_id": r[0], "b_id": r[1], "weight": r[2]} for r in rows]}


@router.get("/map", response_model=MapPlanetListResponse)
def list_map_planets(db: Session = Depends(get_db), current_player=Depends(get_current_player_dep)):
    """Slim planet list for galaxy-map rendering: only the fields the map draws (node, owner,
    capital flag, level, stability, ball color), with no biosphere/terraform payload and no COUNT
    query — the map ignores both. The detail screen re-fetches the full planet by id, so nothing is
    lost. This is the heavy first-load fetch for the map, so keeping it lean matters."""
    ensure_tutorial_colony_planet(db, current_player)
    planets = get_visible_planets(db, current_player)
    return {"planets": planets, "count": len(planets)}


@router.get("/by-name/{name}", response_model=PlanetResponse)
def read_planet_by_name(name: str, db: Session = Depends(get_db), current_player=Depends(get_current_player_dep)):
    return or_404(get_visible_planet_by_name(db, name, current_player), "Planet not found")


@router.get("/{planet_id}", response_model=PlanetResponse)
def read_planet(planet_id: int, db: Session = Depends(get_db), current_player=Depends(get_current_player_dep)):
    return or_404(get_visible_planet_by_id(db, planet_id, current_player), "Planet not found")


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
    if not (current_player.is_admin or current_player.is_owner):
        disallowed = set(update_data) - {"name"}
        if disallowed:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only planet name can be updated")
    result = or_404(update_planet(db, planet_id, update_data), "Planet not found")
    if "name" in update_data:
        try:
            from api.services.after_commit import broadcast_after_commit

            broadcast_after_commit(db, "galaxy_updated", {})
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
    apply_planet_mining(db, planet)
    return inventory_response(db, Item.planet_id, planet_id)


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
def read_planet_neighbors(planet_id: int, db: Session = Depends(get_db), current_player=Depends(get_current_player_dep)):
    """List the SpaceNodes adjacent to this planet in the graph."""
    planet = or_404(get_visible_planet_by_id(db, planet_id, current_player), "Planet not found")
    visible_ids = visible_node_ids(db, current_player)
    nodes = [n for n in neighbors(db, planet.node_id) if n.id in visible_ids]
    return {"nodes": [{"id": n.id, "type": n.type, "name": n.name} for n in nodes]}
