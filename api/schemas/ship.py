"""Pydantic schemas for Ship."""
from pydantic import BaseModel, computed_field
from typing import Optional, List

from api.schemas.base import OrmBaseModel
from .player import PlayerResponse
from .item import ItemResponse
from .planet import SpaceNodeInfo


class ShipBase(BaseModel):
    name: str
    owner_id: int
    generator_id: Optional[int] = None
    battery_id: Optional[int] = None
    engine_id: Optional[int] = None
    energy: int = 0
    last_energy_check: int = 0
    terraform_id: Optional[int] = None
    weapon_id: Optional[int] = None
    shields_id: Optional[int] = None
    sensors_id: Optional[int] = None
    cloaking_id: Optional[int] = None
    level: int = 1
    hold: int = 10000
    hull: int = 1000
    hp: int = 1000
    current_node_id: Optional[int] = None
    destination_node_id: Optional[int] = None
    next_hop_node_id: Optional[int] = None
    initial_departure_epoch_seconds: int = 0
    departure_epoch_seconds: int = 0
    arrival_epoch_seconds: int = 0
    final_arrival_epoch_seconds: int = 0
    paused_epoch_seconds: int = 0
    last_regen_check: int = 0
    stance: str = "neutral"


class ShipCreate(ShipBase):
    pass


class ShipUpdate(BaseModel):
    name: Optional[str] = None
    generator_id: Optional[int] = None
    battery_id: Optional[int] = None
    engine_id: Optional[int] = None
    energy: Optional[int] = None
    terraform_id: Optional[int] = None
    weapon_id: Optional[int] = None
    shields_id: Optional[int] = None
    sensors_id: Optional[int] = None
    cloaking_id: Optional[int] = None
    level: Optional[int] = None
    hold: Optional[int] = None
    hull: Optional[int] = None
    hp: Optional[int] = None
    current_node_id: Optional[int] = None
    destination_node_id: Optional[int] = None
    next_hop_node_id: Optional[int] = None
    arrival_epoch_seconds: Optional[int] = None


class ShipResponse(ShipBase, OrmBaseModel):
    id: int
    owner: Optional[PlayerResponse] = None
    current_node: Optional[SpaceNodeInfo] = None
    destination_node: Optional[SpaceNodeInfo] = None
    generator: Optional[ItemResponse] = None
    battery: Optional[ItemResponse] = None
    engine: Optional[ItemResponse] = None
    terraform: Optional[ItemResponse] = None
    weapon: Optional[ItemResponse] = None
    shields: Optional[ItemResponse] = None
    sensors: Optional[ItemResponse] = None
    cloaking: Optional[ItemResponse] = None

    @computed_field
    @property
    def x(self) -> Optional[int]:
        return self.current_node.x if self.current_node else None

    @computed_field
    @property
    def y(self) -> Optional[int]:
        return self.current_node.y if self.current_node else None

    @computed_field
    @property
    def z(self) -> Optional[int]:
        return self.current_node.z if self.current_node else None

    @computed_field
    @property
    def dest_x(self) -> Optional[int]:
        return self.destination_node.x if self.destination_node else None

    @computed_field
    @property
    def dest_y(self) -> Optional[int]:
        return self.destination_node.y if self.destination_node else None

    @computed_field
    @property
    def dest_z(self) -> Optional[int]:
        return self.destination_node.z if self.destination_node else None


class ShipListResponse(BaseModel):
    ships: List[ShipResponse]
    count: int


class DetectedShipResponse(BaseModel):
    ship: ShipResponse
    tier: str


class DetectedShipListResponse(BaseModel):
    ships: List[DetectedShipResponse]
    count: int
