"""Module action endpoints: equip modules, create terminal items, upgrade mounted modules."""
from dataclasses import asdict
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field

from api.database import get_db
from api.endpoints._deps import get_current_player_dep, get_ship_or_404
from api.schemas.limits import ITEM_NAME_MAX_LENGTH, SHORT_CODE_MAX_LENGTH
from api.services.module_action_service import create_item, equip_module, upgrade_mounted_module

router = APIRouter(prefix="/ships", tags=["module-actions"])


class EquipRequest(BaseModel):
    item_id: Optional[int] = None  # an Item (hold instance) id to equip
    # A slot name to unequip.
    slot: Optional[str] = Field(default=None, max_length=SHORT_CODE_MAX_LENGTH)


class CreateItemRequest(BaseModel):
    name: str = Field(..., max_length=ITEM_NAME_MAX_LENGTH)


class UpgradeMountedModuleRequest(BaseModel):
    slot: str = Field(..., max_length=SHORT_CODE_MAX_LENGTH)  # paid in the slot's own ball colour


class EquipResponse(BaseModel):
    action: str
    slot: str
    item_id: int
    item_name: str
    replaced: Optional[str] = None


class CreateItemResponse(BaseModel):
    item_id: int
    name: str
    cost: int
    token: str


class UpgradeMountedModuleResponse(BaseModel):
    slot: str
    color: str
    level: int
    cost: int
    item_id: int
    name: str
    previous: str


def _require_ship_owner(ship, current_player):
    if ship.owner_id != current_player.id and not (current_player.is_admin or current_player.is_owner):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not your ship")


@router.post("/{ship_id}/equip", response_model=EquipResponse)
def do_equip(ship_id: int, body: EquipRequest, db=Depends(get_db), current_player=Depends(get_current_player_dep)):
    ship = get_ship_or_404(ship_id, db)
    _require_ship_owner(ship, current_player)
    result = equip_module(db, ship, item_id=body.item_id, slot=body.slot)
    return asdict(result)


@router.post("/{ship_id}/create-item", response_model=CreateItemResponse)
def do_create_item(ship_id: int, body: CreateItemRequest, db=Depends(get_db), current_player=Depends(get_current_player_dep)):
    ship = get_ship_or_404(ship_id, db)
    _require_ship_owner(ship, current_player)
    debug = getattr(current_player, 'debug_mode', False)
    result = create_item(db, ship, body.name, debug=debug)
    return asdict(result)


@router.post("/{ship_id}/upgrade-mounted-module", response_model=UpgradeMountedModuleResponse)
def do_upgrade_mounted_module(ship_id: int, body: UpgradeMountedModuleRequest, db=Depends(get_db), current_player=Depends(get_current_player_dep)):
    ship = get_ship_or_404(ship_id, db)
    _require_ship_owner(ship, current_player)
    debug = getattr(current_player, 'debug_mode', False)
    result = upgrade_mounted_module(db, ship, body.slot, debug=debug)
    return asdict(result)
