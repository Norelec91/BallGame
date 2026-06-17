"""Planet action endpoints: terraform, load/unload items, conquer."""
from dataclasses import asdict
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field

from api.database import get_db
from api.endpoints._deps import get_current_player_dep, get_planet_or_404, get_ship_or_404
from api.schemas.limits import (
    ITEM_NAME_MAX_LENGTH,
    PLANET_NAME_MAX_LENGTH,
    SHORT_CODE_MAX_LENGTH,
)
from api.services.planet_action_service import (
    buy_bio,
    claim_planet,
    conquer_planet,
    destroy_item,
    load_item,
    set_sanctuary,
    terraform,
    unload_item,
)

router = APIRouter(prefix="/planets", tags=["planet-actions"])


class TerraformRequest(BaseModel):
    ship_id: int
    attribute: str = Field(..., max_length=SHORT_CODE_MAX_LENGTH)
    increase: bool
    steps: int = 1


class ItemTransferRequest(BaseModel):
    ship_id: int
    item_id: int
    quantity: int


class DestroyItemRequest(BaseModel):
    instance_id: int  # an Item (deposit instance) id to destroy
    quantity: int = 1


class ConquerRequest(BaseModel):
    ship_id: int


class ClaimRequest(BaseModel):
    ship_id: int
    name: str = Field(..., max_length=PLANET_NAME_MAX_LENGTH)


class BuyBioRequest(BaseModel):
    ship_id: int
    bio_type: str = Field(..., max_length=SHORT_CODE_MAX_LENGTH)
    name: Optional[str] = Field(default=None, max_length=ITEM_NAME_MAX_LENGTH)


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


class DestroyItemResponse(BaseModel):
    item_id: int
    item_name: str
    quantity_destroyed: int
    quantity_remaining: int


class ConquerResponse(BaseModel):
    success: bool
    new_owner_id: Optional[int]
    rounds: int
    ship_damage_taken: int
    message: str



class ClaimResponse(BaseModel):
    planet_id: int
    name: str
    level: int
    node_id: int


class BuyBioResponse(BaseModel):
    bio_type: str
    name: str
    count: int
    limit: int
    old_stability: int
    new_stability: int


class SanctuaryRequest(BaseModel):
    on: bool


class SanctuaryResponse(BaseModel):
    planet_id: int
    is_sanctuary: bool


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


@router.post("/{planet_id}/sanctuary", response_model=SanctuaryResponse)
def do_set_sanctuary(planet_id: int, body: SanctuaryRequest, db=Depends(get_db), current_player=Depends(get_current_player_dep)):
    # Sanctuaries are designated by the GAME owner/admin, not the planet's owner.
    if not (current_player.is_admin or current_player.is_owner):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Game owner only")
    planet = get_planet_or_404(planet_id, db)
    is_sanctuary = set_sanctuary(db, planet, body.on)
    return SanctuaryResponse(planet_id=planet_id, is_sanctuary=is_sanctuary)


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


@router.post("/{planet_id}/destroy-item", response_model=DestroyItemResponse)
def do_destroy_item(planet_id: int, body: DestroyItemRequest, db=Depends(get_db), current_player=Depends(get_current_player_dep)):
    planet = get_planet_or_404(planet_id, db)
    _require_planet_owner(planet, current_player)
    result = destroy_item(db, planet, body.instance_id, body.quantity)
    return asdict(result)


@router.post("/{planet_id}/conquer", response_model=ConquerResponse)
def do_conquer(planet_id: int, body: ConquerRequest, db=Depends(get_db), current_player=Depends(get_current_player_dep)):
    planet = get_planet_or_404(planet_id, db)
    ship = get_ship_or_404(body.ship_id, db)
    _require_ship_owner(ship, current_player)
    result = conquer_planet(db, ship, planet)
    return asdict(result)



@router.post("/{planet_id}/claim", response_model=ClaimResponse)
def do_claim(planet_id: int, body: ClaimRequest, db=Depends(get_db), current_player=Depends(get_current_player_dep)):
    planet = get_planet_or_404(planet_id, db)
    ship = get_ship_or_404(body.ship_id, db)
    _require_ship_owner(ship, current_player)
    debug = getattr(current_player, 'debug_mode', False)
    result = claim_planet(db, ship, planet, body.name, debug=debug)
    return asdict(result)


@router.post("/{planet_id}/buy-bio", response_model=BuyBioResponse)
def do_buy_bio(planet_id: int, body: BuyBioRequest, db=Depends(get_db), current_player=Depends(get_current_player_dep)):
    planet = get_planet_or_404(planet_id, db)
    ship = get_ship_or_404(body.ship_id, db)
    _require_ship_owner(ship, current_player)
    debug = getattr(current_player, 'debug_mode', False)
    result = buy_bio(db, ship, planet, body.bio_type, body.name, debug=debug)
    return asdict(result)
