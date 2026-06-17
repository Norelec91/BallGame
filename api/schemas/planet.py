"""Pydantic schemas for Planet."""
from pydantic import BaseModel, Field, computed_field
from typing import Optional, List

from api.schemas.base import OrmBaseModel
from api.schemas.limits import PLANET_NAME_MAX_LENGTH, SHORT_CODE_MAX_LENGTH
from game.economy import (
    ball_capacity as _ball_capacity,
    ball_production_rate as _ball_production_rate,
)
from game.npc_players import DORONZO
from .player import PlayerPublicResponse


class SpaceNodeInfo(OrmBaseModel):
    id: int
    type: str = Field(..., max_length=SHORT_CODE_MAX_LENGTH)
    name: str = Field(..., max_length=PLANET_NAME_MAX_LENGTH)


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
    is_sanctuary: bool = False
    last_decay_check: int = 0
    grass_names: List[str] = Field(default_factory=list)
    plant_names: List[str] = Field(default_factory=list)
    tree_names: List[str] = Field(default_factory=list)
    herbivore_names: List[str] = Field(default_factory=list)
    carnivore_names: List[str] = Field(default_factory=list)
    hue: Optional[int] = None
    ball_color: str = Field(default="red", max_length=SHORT_CODE_MAX_LENGTH)


class PlanetCreate(PlanetBase):
    pass


class PlanetUpdate(BaseModel):
    name: Optional[str] = Field(default=None, max_length=PLANET_NAME_MAX_LENGTH)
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
    owner: Optional[PlayerPublicResponse] = None
    # Read from the ORM to derive `is_free` below, but not serialized (a planet's tutorial
    # reservation is internal); the map list already only ever carries the caller's own.
    tutorial_owner_id: Optional[int] = Field(default=None, exclude=True)

    @computed_field
    @property
    def name(self) -> str:
        return self.node.name

    @computed_field
    @property
    def is_doronzo(self) -> bool:
        """True when this planet is currently owned by the Doronzo Empire NPC. The map uses this
        to leave the NPC core planets unlabeled."""
        return self.owner is not None and self.owner.username == DORONZO.username

    @computed_field
    @property
    def is_free(self) -> bool:
        """A public, unclaimed planet with no tutorial reservation. The map draws these
        only as edge endpoints (graph junctions), not as selectable planet markers."""
        return self.owner_id is None and self.tutorial_owner_id is None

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


class MapPlanetResponse(OrmBaseModel):
    """Slim planet projection for galaxy-map rendering: only the fields the map actually draws. The
    detail screen re-fetches the full planet by id, so the heavy biosphere/terraform payload (and
    the per-planet economy computeds) are omitted here. Kept a strict subset of PlanetResponse so it
    can populate the same client planet list without breaking other readers."""
    id: int
    node_id: int
    node: SpaceNodeInfo
    owner_id: Optional[int] = None
    owner: Optional[PlayerPublicResponse] = None
    is_capital: bool = False
    is_sanctuary: bool = False
    level: int = 0
    stability: int = 0
    ball_color: str = Field(default="red", max_length=SHORT_CODE_MAX_LENGTH)
    # Dive-globe appearance: the in-map 3D globes skin from these so the map needs NO per-planet detail
    # fetch (the heavy biosphere/terraform/economy payload is still omitted). Kept in sync with the fields
    # the viewer reads (game-engine diveParams / Planet.svelte viewerParams).
    atmosphere: int = 0
    temperature: int = 0
    grass: int = 0
    plants: int = 0
    trees: int = 0
    hue: Optional[int] = None

    @computed_field
    @property
    def name(self) -> str:
        return self.node.name

    @computed_field
    @property
    def is_doronzo(self) -> bool:
        """True when this planet is currently owned by the Doronzo Empire NPC (left unlabeled)."""
        return self.owner is not None and self.owner.username == DORONZO.username


class MapPlanetListResponse(BaseModel):
    planets: List[MapPlanetResponse]
    count: int
