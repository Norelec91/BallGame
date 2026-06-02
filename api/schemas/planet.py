"""Pydantic schemas for Planet."""
from pydantic import BaseModel, Field, computed_field
from typing import Optional, List

from api.schemas.base import OrmBaseModel
from game.economy import (
    ball_capacity as _ball_capacity,
    ball_production_rate as _ball_production_rate,
)
from .player import PlayerResponse


class SpaceNodeInfo(OrmBaseModel):
    id: int
    type: str
    x: int
    y: int
    z: int
    name: str


class PlanetBase(BaseModel):
    node_id: int
    start_atmosphere: int = 0
    start_temperature: int = 0
    atmosphere: int = 0
    temperature: int = 0
    level: int = 0
    stability: int = 0
    grass: int = 0
    plants: int = 0
    trees: int = 0
    herbivores: int = 0
    carnivores: int = 0
    last_mine_check: int = 0
    is_capital: bool = False
    last_decay_check: int = 0
    grass_names: List[str] = Field(default_factory=list)
    plant_names: List[str] = Field(default_factory=list)
    tree_names: List[str] = Field(default_factory=list)
    herbivore_names: List[str] = Field(default_factory=list)
    carnivore_names: List[str] = Field(default_factory=list)
    hue: Optional[int] = None
    hue2: Optional[int] = None
    hue3: Optional[int] = None
    ball_color: str = "red"


class PlanetCreate(PlanetBase):
    pass


class PlanetUpdate(BaseModel):
    name: Optional[str] = None
    node_id: Optional[int] = None
    owner_id: Optional[int] = None
    atmosphere: Optional[int] = None
    temperature: Optional[int] = None
    level: Optional[int] = None
    stability: Optional[int] = None
    grass: Optional[int] = None
    plants: Optional[int] = None
    trees: Optional[int] = None
    herbivores: Optional[int] = None
    carnivores: Optional[int] = None
    is_capital: Optional[bool] = None


class PlanetResponse(PlanetBase, OrmBaseModel):
    id: int
    node: SpaceNodeInfo
    owner_id: Optional[int] = None
    owner: Optional[PlayerResponse] = None

    @computed_field
    @property
    def x(self) -> int:
        return self.node.x

    @computed_field
    @property
    def y(self) -> int:
        return self.node.y

    @computed_field
    @property
    def z(self) -> int:
        return self.node.z

    @computed_field
    @property
    def name(self) -> str:
        return self.node.name

    @computed_field
    @property
    def ball_capacity(self) -> int:
        """Maximum balls storable on this planet at its current stability."""
        return _ball_capacity(self.stability)

    @computed_field
    @property
    def production_rate(self) -> int:
        """Balls mined per second at this planet's current stability."""
        return _ball_production_rate(self.stability)


class PlanetListResponse(BaseModel):
    planets: List[PlanetResponse]
    count: int
