"""Ship action endpoints: move, attack-ship."""
from dataclasses import asdict
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, field_validator

from api.database import get_db
from api.endpoints._deps import get_current_player_dep, get_ship_or_404
from api.services.ship_action_service import (
    attack_ship,
    destroy_item,
    move_ship,
    preview_route,
    recall_ship,
    repair_ship,
    set_module_overvolt,
    upgrade_ship,
    use_item,
)
from api.services.jump_service import begin_jump, cancel_jump, save_waypoint
from api.schemas.waypoints import WaypointResponse, JumpResponse
from game.economy import OVERVOLTABLE_SLOTS
from api.services.planet_service import map_node_ids, visible_node_ids

router = APIRouter(prefix="/ships", tags=["ship-actions"])


class MoveRequest(BaseModel):
    destination_node_id: int


_VALID_STANCES = {"aggressive", "defensive", "evasive"}


class AttackShipRequest(BaseModel):
    target_ship_id: int
    stance: str = "defensive"

    @field_validator("stance")
    @classmethod
    def validate_stance(cls, v: str) -> str:
        if v not in _VALID_STANCES:
            raise ValueError(f"stance must be one of {sorted(_VALID_STANCES)}")
        return v


class SetStanceRequest(BaseModel):
    stance: str

    @field_validator("stance")
    @classmethod
    def validate_stance(cls, v: str) -> str:
        if v not in _VALID_STANCES:
            raise ValueError(f"stance must be one of {sorted(_VALID_STANCES)}")
        return v


class SetOvervoltRequest(BaseModel):
    slot: str
    on: bool

    @field_validator("slot")
    @classmethod
    def validate_slot(cls, v: str) -> str:
        if v not in OVERVOLTABLE_SLOTS:
            raise ValueError(f"slot must be one of {sorted(OVERVOLTABLE_SLOTS)}")
        return v


class MoveResponse(BaseModel):
    destination_node_id: int
    next_hop_node_id: int
    hops: int
    total_weight: int
    eta_seconds: int
    total_eta_seconds: int
    arrival_epoch_seconds: int
    departure_epoch_seconds: int
    final_arrival_epoch_seconds: int
    current_node_id: int = 0
    path: list[int] = []


class AttackShipResponse(BaseModel):
    attacker_wins: bool
    winner_id: int
    loser_id: int
    fight_rounds: int
    dmg_to_target: int
    dmg_to_attacker: int
    ambush: bool = False
    opening_side: str = "attacker"
    opening_damage: int = 0
    attacker_crits: int = 0
    boarded: bool = False
    board_attacker_wins: bool = False
    board_fight_rounds: int = 0
    board_survivors: int = 0
    board_surviving_garrison: int = 0
    loot: list = []
    # Set when the defeated defender was guarding a conquerable enemy planet at the shared node, so the
    # client can offer a "go to planet" shortcut to finish the conquest.
    target_planet_id: Optional[int] = None
    target_planet_name: Optional[str] = None
    target_planet_node_id: Optional[int] = None


class ShipUpgradeResponse(BaseModel):
    level: int
    hull: int
    hold: int
    hp: int
    cost: int
    next_cost: Optional[int]


class ShipRepairResponse(BaseModel):
    hp: int
    hull: int
    cost: int


class RecallResponse(BaseModel):
    current_node_id: int
    next_hop_node_id: Optional[int]
    destination_node_id: Optional[int]
    departure_epoch_seconds: int
    arrival_epoch_seconds: int
    final_arrival_epoch_seconds: int


class UseItemRequest(BaseModel):
    item_id: int


class UseItemResponse(BaseModel):
    message: str
    kind: str = "message"
    session_token: Optional[str] = None
    terminal_name: Optional[str] = None


class DestroyItemRequest(BaseModel):
    instance_id: int  # an Item (hold instance) id to destroy
    quantity: int = 1


class DestroyItemResponse(BaseModel):
    item_id: int
    item_name: str
    quantity_destroyed: int
    quantity_remaining: int


class JumpRequest(BaseModel):
    node_id: int


def _require_ship_owner(ship, current_player):
    if ship.owner_id != current_player.id and not (current_player.is_admin or current_player.is_owner):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not your ship")


@router.post("/{ship_id}/move", response_model=MoveResponse)
def move(ship_id: int, body: MoveRequest, db=Depends(get_db), current_player=Depends(get_current_player_dep)):
    ship = get_ship_or_404(ship_id, db)
    _require_ship_owner(ship, current_player)
    debug = getattr(current_player, 'debug_mode', False)
    result = move_ship(db, ship, body.destination_node_id, debug=debug)
    return asdict(result)


@router.post("/{ship_id}/set-stance")
def set_stance(ship_id: int, body: SetStanceRequest, db=Depends(get_db), current_player=Depends(get_current_player_dep)):
    ship = get_ship_or_404(ship_id, db, for_update=True)
    _require_ship_owner(ship, current_player)
    ship.stance = body.stance
    db.flush()
    return {"stance": ship.stance}


@router.post("/{ship_id}/overvolt")
def set_overvolt(ship_id: int, body: SetOvervoltRequest, db=Depends(get_db), current_player=Depends(get_current_player_dep)):
    """Toggle a module's live overvolt: more output for extra energy drain, bursting from the
    battery until the brownout disengages it. Returns the refreshed ship payload."""
    ship = get_ship_or_404(ship_id, db)
    _require_ship_owner(ship, current_player)
    return set_module_overvolt(db, ship, body.slot, body.on)


@router.post("/{ship_id}/attack-ship", response_model=AttackShipResponse)
def attack(ship_id: int, body: AttackShipRequest, db=Depends(get_db), current_player=Depends(get_current_player_dep)):
    ship = get_ship_or_404(ship_id, db)
    _require_ship_owner(ship, current_player)
    result = attack_ship(db, ship, body.target_ship_id, body.stance)
    return asdict(result)


@router.post("/{ship_id}/upgrade", response_model=ShipUpgradeResponse)
def upgrade(ship_id: int, db=Depends(get_db), current_player=Depends(get_current_player_dep)):
    ship = get_ship_or_404(ship_id, db)
    _require_ship_owner(ship, current_player)
    debug = getattr(current_player, 'debug_mode', False)
    result = upgrade_ship(db, ship, debug=debug)
    return asdict(result)


@router.post("/{ship_id}/repair", response_model=ShipRepairResponse)
def repair(ship_id: int, db=Depends(get_db), current_player=Depends(get_current_player_dep)):
    ship = get_ship_or_404(ship_id, db)
    _require_ship_owner(ship, current_player)
    debug = getattr(current_player, 'debug_mode', False)
    result = repair_ship(db, ship, debug=debug)
    return asdict(result)


@router.get("/{ship_id}/path/{to_node_id}")
def get_path(ship_id: int, to_node_id: int, db=Depends(get_db), current_player=Depends(get_current_player_dep)):
    ship = get_ship_or_404(ship_id, db)
    _require_ship_owner(ship, current_player)
    if not ship.current_node_id:
        return {"path": []}
    # Destination must be targetable (visible), but the route may legitimately pass through
    # nodes shown on the map yet not interactable (e.g. other players' tutorial colonies), so
    # validate the path against the map's node set, not the narrower visibility set — matching
    # move_ship. Otherwise a path through a hidden colony is dropped and the route line vanishes.
    if to_node_id not in visible_node_ids(db, current_player):
        return {"path": []}
    routable_ids = map_node_ids(db, current_player)
    # Preview the route the ship will actually take: for a mid-arc ship this runs the same
    # continue-vs-reverse decision as move_ship (anchored at its current node), so the drawn line
    # matches the real move instead of a shortest path from the node behind it.
    path = preview_route(db, ship, to_node_id)
    if path and any(node_id not in routable_ids for node_id in path):
        return {"path": []}
    return {"path": path or []}


@router.post("/{ship_id}/recall", response_model=RecallResponse)
def do_recall(ship_id: int, db=Depends(get_db), current_player=Depends(get_current_player_dep)):
    ship = get_ship_or_404(ship_id, db)
    _require_ship_owner(ship, current_player)
    result = recall_ship(db, ship)
    return asdict(result)


@router.post("/{ship_id}/save-waypoint", response_model=WaypointResponse)
def do_save_waypoint(ship_id: int, db=Depends(get_db), current_player=Depends(get_current_player_dep)):
    ship = get_ship_or_404(ship_id, db)
    _require_ship_owner(ship, current_player)
    return asdict(save_waypoint(db, ship))


@router.post("/{ship_id}/jump", response_model=JumpResponse)
def do_jump(ship_id: int, body: JumpRequest, db=Depends(get_db), current_player=Depends(get_current_player_dep)):
    ship = get_ship_or_404(ship_id, db)
    _require_ship_owner(ship, current_player)
    return asdict(begin_jump(db, ship, body.node_id))


@router.post("/{ship_id}/jump/cancel", response_model=JumpResponse)
def do_cancel_jump(ship_id: int, db=Depends(get_db), current_player=Depends(get_current_player_dep)):
    ship = get_ship_or_404(ship_id, db)
    _require_ship_owner(ship, current_player)
    return asdict(cancel_jump(db, ship))


@router.post("/{ship_id}/use-item", response_model=UseItemResponse)
def do_use_item(ship_id: int, body: UseItemRequest, db=Depends(get_db), current_player=Depends(get_current_player_dep)):
    ship = get_ship_or_404(ship_id, db)
    _require_ship_owner(ship, current_player)
    result = use_item(db, ship, body.item_id)
    return asdict(result)


@router.post("/{ship_id}/destroy-item", response_model=DestroyItemResponse)
def do_destroy_item(ship_id: int, body: DestroyItemRequest, db=Depends(get_db), current_player=Depends(get_current_player_dep)):
    ship = get_ship_or_404(ship_id, db)
    _require_ship_owner(ship, current_player)
    result = destroy_item(db, ship, body.instance_id, body.quantity)
    return asdict(result)
