"""Planet service layer."""
from typing import Optional, List
from sqlalchemy.orm import Session, selectinload

from models import Planet, Ship, SpaceNode
from api.services import crud
from game.economy import effective_cloaking, detection_tier


def _planet_query(db: Session):
    return db.query(Planet).options(selectinload(Planet.owner), selectinload(Planet.node))


def get_planet_by_id(db: Session, planet_id: int) -> Optional[Planet]:
    return _planet_query(db).filter(Planet.id == planet_id).first()


def get_planet_by_name(db: Session, name: str) -> Optional[Planet]:
    return (
        _planet_query(db)
        .join(SpaceNode, Planet.node_id == SpaceNode.id)
        .filter(SpaceNode.name == name)
        .first()
    )


def get_planets_by_owner(db: Session, owner_id: int) -> List[Planet]:
    return _planet_query(db).filter(Planet.owner_id == owner_id).all()


def get_all_planets(db: Session, skip: int = 0, limit: int = 100) -> List[Planet]:
    return _planet_query(db).offset(skip).limit(limit).all()


def create_planet(db: Session, planet_data: dict) -> Planet:
    return crud.create(db, Planet, planet_data)


def update_planet(db: Session, planet_id: int, update_data: dict) -> Optional[Planet]:
    new_name = update_data.pop("name", None)
    planet = crud.update(db, Planet, planet_id, update_data)
    if planet and new_name is not None:
        node = db.get(SpaceNode, planet.node_id)
        if node:
            clean = new_name.strip()
            if not clean:
                from fastapi import HTTPException
                raise HTTPException(status_code=400, detail="Planet name is required")
            dup = db.query(SpaceNode).filter(
                SpaceNode.name == clean, SpaceNode.id != planet.node_id
            ).first()
            if dup is not None:
                from fastapi import HTTPException
                raise HTTPException(status_code=400, detail=f"Name '{clean}' is already in use")
            node.name = clean
            db.commit()
            db.refresh(planet)
    return planet


def delete_planet(db: Session, planet_id: int) -> bool:
    return crud.delete(db, Planet, planet_id)


def count_planets(db: Session) -> int:
    return db.query(Planet).count()


def planet_detected_ships(db: Session, planet: Planet) -> List[tuple[Ship, str]]:
    """Co-orbiting ships visible from the planet. Non-cloaked ships are always contact-visible.
    Ships belonging to the planet owner are excluded.
    """
    ships = (
        db.query(Ship)
        .options(selectinload(Ship.owner))
        .filter(
            Ship.current_node_id == planet.node_id,
            Ship.arrival_epoch_seconds == 0,
        )
        .all()
    )

    rows = []
    for s in ships:
        if s.owner_id == planet.owner_id:
            continue
        tier = detection_tier(0, effective_cloaking(db, s))
        if tier == "hidden":
            continue
        rows.append((s, tier))
    return rows
