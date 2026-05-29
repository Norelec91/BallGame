"""Planet action endpoints: terraform, load/unload items, invade."""
from dataclasses import asdict
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel

from api.database import get_db
from api.endpoints._deps import get_current_player_dep, get_planet_or_404, get_ship_or_404
from api.services.planet_action_service import (
    buy_bio,
    colonize_planet,
    invade_planet,
    load_item,
    preview_invade_planet,
    terraform,
    unload_item,
)

router = APIRouter(prefix="/planets", tags=["planet-actions"])


class TerraformRequest(BaseModel):
    ship_id: int
    attribute: str
    increase: bool
    steps: int = 1


class ItemTransferRequest(BaseModel):
    ship_id: int
    item_id: int
    quantity: int


class InvadeRequest(BaseModel):
    ship_id: int


class ColonizeRequest(BaseModel):
    ship_id: int
    name: str


class BuyBioRequest(BaseModel):
    ship_id: int
    bio_type: str
    name: Optional[str] = None


class TerraformResponse(BaseModel):
    attribute: str
    new_value: int
    old_level: int
    new_level: int
    stability_dropped: bool
    new_stability: int
    steps_done: int


class ItemTransferResponse(BaseModel):
    item_id: int
    item_name: str
    quantity_moved: int
    planet_qty_after: int
    ship_qty_after: int


class InvadeResponse(BaseModel):
    new_owner_id: Optional[int]


class InvadePreviewResponse(BaseModel):
    can_invade: bool
    blocker: Optional[str]
    defender_ship_name: Optional[str]


class ColonizeResponse(BaseModel):
    planet_id: int
    name: str
    level: int
    node_id: int
    node_x: int
    node_y: int
    node_z: int


class BuyBioResponse(BaseModel):
    bio_type: str
    name: str
    count: int
    limit: int
    old_stability: int
    new_stability: int


def _require_ship_owner(ship, current_player):
    if ship.owner_id != current_player.id and not (current_player.is_admin or current_player.is_owner):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not your ship")


def _require_planet_owner(planet, current_player):
    if planet.owner_id != current_player.id and not (current_player.is_admin or current_player.is_owner):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not your planet")


@router.post("/{planet_id}/terraform", response_model=TerraformResponse)
def do_terraform(planet_id: int, body: TerraformRequest, db=Depends(get_db), current_player=Depends(get_current_player_dep)):
    planet = get_planet_or_404(planet_id, db)
    ship = get_ship_or_404(body.ship_id, db)
    _require_ship_owner(ship, current_player)
    result = terraform(db, ship, planet, body.attribute, body.increase, body.steps,
                       debug=current_player.debug_mode)
    return asdict(result)


@router.post("/{planet_id}/load-item", response_model=ItemTransferResponse)
def do_load_item(planet_id: int, body: ItemTransferRequest, db=Depends(get_db), current_player=Depends(get_current_player_dep)):
    planet = get_planet_or_404(planet_id, db)
    ship = get_ship_or_404(body.ship_id, db)
    _require_ship_owner(ship, current_player)
    result = load_item(db, ship, planet, body.item_id, body.quantity)
    return asdict(result)


@router.post("/{planet_id}/unload-item", response_model=ItemTransferResponse)
def do_unload_item(planet_id: int, body: ItemTransferRequest, db=Depends(get_db), current_player=Depends(get_current_player_dep)):
    planet = get_planet_or_404(planet_id, db)
    ship = get_ship_or_404(body.ship_id, db)
    _require_ship_owner(ship, current_player)
    result = unload_item(db, ship, planet, body.item_id, body.quantity)
    return asdict(result)


@router.post("/{planet_id}/invade", response_model=InvadeResponse)
def do_invade(planet_id: int, body: InvadeRequest, db=Depends(get_db), current_player=Depends(get_current_player_dep)):
    planet = get_planet_or_404(planet_id, db)
    ship = get_ship_or_404(body.ship_id, db)
    _require_ship_owner(ship, current_player)
    result = invade_planet(db, ship, planet)
    return asdict(result)


@router.post("/{planet_id}/invade-preview", response_model=InvadePreviewResponse)
def preview_invade(planet_id: int, body: InvadeRequest, db=Depends(get_db), current_player=Depends(get_current_player_dep)):
    planet = get_planet_or_404(planet_id, db)
    ship = get_ship_or_404(body.ship_id, db)
    _require_ship_owner(ship, current_player)
    result = preview_invade_planet(db, ship, planet)
    return asdict(result)


@router.post("/{planet_id}/colonize", response_model=ColonizeResponse)
def do_colonize(planet_id: int, body: ColonizeRequest, db=Depends(get_db), current_player=Depends(get_current_player_dep)):
    planet = get_planet_or_404(planet_id, db)
    ship = get_ship_or_404(body.ship_id, db)
    _require_ship_owner(ship, current_player)
    debug = getattr(current_player, 'debug_mode', False)
    result = colonize_planet(db, ship, planet, body.name, debug=debug)
    return asdict(result)


@router.post("/{planet_id}/buy-bio", response_model=BuyBioResponse)
def do_buy_bio(planet_id: int, body: BuyBioRequest, db=Depends(get_db), current_player=Depends(get_current_player_dep)):
    planet = get_planet_or_404(planet_id, db)
    ship = get_ship_or_404(body.ship_id, db)
    _require_ship_owner(ship, current_player)
    debug = getattr(current_player, 'debug_mode', False)
    result = buy_bio(db, ship, planet, body.bio_type, body.name, debug=debug)
    return asdict(result)
