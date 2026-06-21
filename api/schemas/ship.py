"""Pydantic schemas for Ship."""
from pydantic import BaseModel, Field, computed_field
from typing import Optional, List

from api.schemas.base import OrmBaseModel
from api.schemas.limits import SHIP_NAME_MAX_LENGTH, SHORT_CODE_MAX_LENGTH
from game.economy import (
    battery_capacity as _battery_capacity,
    effective_attack_value as _effective_attack_value,
    effective_cloaking as _effective_cloaking,
    effective_defense_value as _effective_defense_value,
    effective_sensors as _effective_sensors,
    effective_terraform as _effective_terraform,
    engine_speed as _engine_speed,
    generator_production as _generator_production,
    next_ship_upgrade_cost,
    ship_energy_consumption as _ship_energy_consumption,
    ship_powered as _ship_powered,
    ship_repair_cost,
)
from .player import PlayerPublicResponse
from .item import ItemResponse
from .planet import SpaceNodeInfo


class _SchemaModuleDb:
    def __init__(self, modules: dict[int, ItemResponse]):
        self.modules = modules

    def get(self, _model, item_id: int):
        return self.modules.get(item_id)


class ShipBase(BaseModel):
    name: str = Field(..., max_length=SHIP_NAME_MAX_LENGTH)
    owner_id: int
    generator_id: Optional[int] = None
    battery_id: Optional[int] = None
    engine_id: Optional[int] = None
    energy: Optional[int] = 0   # None on the redacted recon view of a foreign ship (charge hidden)
    last_energy_check: int = 0
    terraform_id: Optional[int] = None
    weapon_id: Optional[int] = None
    shields_id: Optional[int] = None
    sensors_id: Optional[int] = None
    cloaking_id: Optional[int] = None
    overvolt_weapon: bool = False
    overvolt_shields: bool = False
    overvolt_sensors: bool = False
    overvolt_cloaking: bool = False
    overvolt_engine: bool = False
    overvolt_terraform: bool = False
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
    jump_target_node_id: Optional[int] = None
    jump_ready_epoch_seconds: int = 0
    jump_cooldown_until: int = 0
    stance: str = Field(default="defensive", max_length=SHORT_CODE_MAX_LENGTH)


class ShipCreate(ShipBase):
    pass


class ShipUpdate(BaseModel):
    name: Optional[str] = Field(default=None, max_length=SHIP_NAME_MAX_LENGTH)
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
    owner: Optional[PlayerPublicResponse] = None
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
    def faction_tag(self) -> Optional[str]:
        """The owner's faction tag, shown after the ship name on the map. None when unaffiliated."""
        return self.owner.faction_tag if self.owner else None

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

    def _module_lookup(self) -> _SchemaModuleDb:
        return _SchemaModuleDb({m.id: m for m in self._equipped_modules()})

    def _with_slot_ids(self):
        """Schema-only helper: use nested module ids when direct slot ids are absent."""
        class ShipWithSlotIds:
            pass

        ship = ShipWithSlotIds()
        for name, value in self.__dict__.items():
            setattr(ship, name, value)
        for slot in (
            "generator", "battery", "engine", "terraform",
            "weapon", "shields", "sensors", "cloaking",
        ):
            attr = f"{slot}_id"
            if getattr(ship, attr, None) is None:
                module = getattr(self, slot, None)
                if module is not None:
                    setattr(ship, attr, module.id)
        return ship

    @computed_field
    @property
    def battery_capacity(self) -> int:
        """Maximum energy the battery module can store."""
        return _battery_capacity(self.battery)

    @computed_field
    @property
    def generator_production(self) -> int:
        """Energy/second the ship produces from effective generator output."""
        return _generator_production(self.generator, self._equipped_modules())

    @computed_field
    @property
    def energy_consumption_idle(self) -> int:
        """Energy/second consumed while idle: passive draw plus live overvolt strain."""
        return _ship_energy_consumption(self._module_lookup(), self._with_slot_ids(), moving=False)

    @computed_field
    @property
    def energy_consumption_moving(self) -> int:
        """Energy/second consumed while traveling: passive draw plus live overvolt strain."""
        return _ship_energy_consumption(self._module_lookup(), self._with_slot_ids(), moving=True)

    @computed_field
    @property
    def powered(self) -> bool:
        """Whether the ship's modules are powered (battery charge or generator covers load,
        overvolt strain included)."""
        return _ship_powered(self._module_lookup(), self._with_slot_ids())

    @computed_field
    @property
    def effective_attack(self) -> int:
        """Attack rating: effective weapon output, 0 when unpowered, boosted while overvolted."""
        return _effective_attack_value(
            self.weapon, self._equipped_modules(), powered=self.powered, overvolted=self.overvolt_weapon,
        )

    @computed_field
    @property
    def effective_defense(self) -> int:
        """Defense rating: effective shield output, 0 when unpowered, boosted while overvolted."""
        return _effective_defense_value(
            self.shields, self._equipped_modules(), powered=self.powered, overvolted=self.overvolt_shields,
        )

    @computed_field
    @property
    def engine_speed(self) -> int:
        """Travel speed from effective engine output plus blue bonuses."""
        return _engine_speed(self._module_lookup(), self._with_slot_ids())

    @computed_field
    @property
    def effective_sensors(self) -> int:
        """Sensor rating from effective sensors output, 0 when unpowered."""
        return _effective_sensors(self._module_lookup(), self._with_slot_ids())

    @computed_field
    @property
    def effective_cloaking(self) -> int:
        """Cloaking rating from effective cloaking output, 0 when unpowered."""
        return _effective_cloaking(self._module_lookup(), self._with_slot_ids())

    @computed_field
    @property
    def effective_terraform(self) -> int:
        """Terraform rating from effective terraform output, 0 when unpowered."""
        return _effective_terraform(self._module_lookup(), self._with_slot_ids())


class ShipListResponse(BaseModel):
    ships: List[ShipResponse]
    count: int


class MapShipMarker(BaseModel):
    """Minimal data to draw another ship on the map: position/hop fields for placement and
    interpolation, plus the detection tier. Identity (owner_id, name) is withheld for the
    'contact' tier, which renders as an anonymous blip."""
    id: int
    tier: str
    owner_id: Optional[int] = None
    name: Optional[str] = None
    faction_tag: Optional[str] = None   # owner's faction tag (intel tier only); rendered after the name
    current_node_id: Optional[int] = None
    next_hop_node_id: Optional[int] = None
    departure_epoch_seconds: int = 0
    arrival_epoch_seconds: int = 0
    paused_epoch_seconds: int = 0


class MapShipListResponse(BaseModel):
    ships: List[MapShipMarker]
    count: int


class DetectedShipResponse(BaseModel):
    ship: ShipResponse
    tier: str


class DetectedShipListResponse(BaseModel):
    ships: List[DetectedShipResponse]
    count: int
