"""Pydantic schemas for Ship."""
from pydantic import BaseModel, computed_field
from typing import Optional, List

from api.schemas.base import OrmBaseModel
from game.economy import (
    battery_capacity as _battery_capacity,
    effective_attack_value as _effective_attack_value,
    effective_defense_value as _effective_defense_value,
    energy_consumption as _energy_consumption,
    generator_production as _generator_production,
    is_powered as _is_powered,
    next_ship_upgrade_cost,
    ship_is_moving as _ship_is_moving,
    ship_repair_cost,
)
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
    def upgrade_cost(self) -> Optional[int]:
        """Balls to raise this ship one level, or None when already at max level."""
        return next_ship_upgrade_cost(self.level)

    @computed_field
    @property
    def repair_cost(self) -> int:
        """Balls to restore this ship to full HP (0 when already at full hull)."""
        return ship_repair_cost(self.hull, self.hp)

    def _equipped_modules(self) -> list:
        return [m for m in (
            self.generator, self.battery, self.engine, self.terraform,
            self.weapon, self.shields, self.sensors, self.cloaking,
        ) if m is not None]

    @computed_field
    @property
    def battery_capacity(self) -> int:
        """Maximum energy the battery module can store."""
        return _battery_capacity(self.battery)

    @computed_field
    @property
    def generator_production(self) -> int:
        """Energy/second the ship produces (generator base + yellow bonuses on all modules)."""
        return _generator_production(self.generator, self._equipped_modules())

    @computed_field
    @property
    def energy_consumption_idle(self) -> int:
        """Energy/second consumed while idle (sensors + cloaking + terraform)."""
        return _energy_consumption(self.sensors, self.cloaking, self.terraform, self.engine, moving=False)

    @computed_field
    @property
    def energy_consumption_moving(self) -> int:
        """Energy/second consumed while traveling (idle modules + engine)."""
        return _energy_consumption(self.sensors, self.cloaking, self.terraform, self.engine, moving=True)

    @computed_field
    @property
    def powered(self) -> bool:
        """Whether the ship's modules are powered (battery charge or generator covers load)."""
        return _is_powered(
            self.energy, self.generator, self._equipped_modules(),
            self.sensors, self.cloaking, self.terraform, self.engine,
            moving=_ship_is_moving(self),
        )

    @computed_field
    @property
    def effective_attack(self) -> int:
        """Attack rating: weapon bonus + orange bonuses, 0 when unpowered."""
        return _effective_attack_value(self.weapon, self._equipped_modules(), powered=self.powered)

    @computed_field
    @property
    def effective_defense(self) -> int:
        """Defense rating: shields bonus + orange bonuses, 0 when unpowered."""
        return _effective_defense_value(self.shields, self._equipped_modules(), powered=self.powered)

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
