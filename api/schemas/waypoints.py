"""Pydantic schemas for waypoints and jumps (shared by the ship-action endpoints and the /waypoints
router). Responses are built from the jump_service dataclasses (from_attributes)."""
from typing import Optional

from api.schemas.base import OrmBaseModel


class WaypointResponse(OrmBaseModel):
    id: int                # 0 = player capital ('Home'), -1 = owner capital ('Hub'); a real row id otherwise
    node_id: int
    created_at: int
    is_default: bool
    node_name: str = ""


class JumpResponse(OrmBaseModel):
    jump_target_node_id: Optional[int]
    jump_ready_epoch_seconds: int
    energy_cost: int
    jump_cooldown_until: int
