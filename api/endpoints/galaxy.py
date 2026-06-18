"""Galaxy graph endpoints — the full-local map model.

The client downloads the STATIC galaxy topology once (`/graph`), caches it in IndexedDB keyed by
`/version`, and computes node positions itself (a pure function of the id). Pan/zoom then never hit the
network. Only live ownership (`/ownership`, kept fresh by SSE) and on-demand planet detail (`/planets/{id}`)
remain dynamic. See api/services/planet_service.py galaxy_version/galaxy_graph/galaxy_ownership.
"""
from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from api.database import get_db
from api.endpoints._deps import get_current_player_dep
from api.services.planet_service import (
    galaxy_appearance,
    galaxy_graph,
    galaxy_ownership,
    galaxy_sanctuaries,
    galaxy_version,
)

router = APIRouter(prefix="/galaxy", tags=["galaxy"])


@router.get("/version")
def read_galaxy_version(db: Session = Depends(get_db), current_player=Depends(get_current_player_dep)):
    """Cheap topology signature; the client re-downloads /graph only when this changes."""
    return {"version": galaxy_version(db, current_player)}


@router.get("/graph")
def read_galaxy_graph(db: Session = Depends(get_db), current_player=Depends(get_current_player_dep)):
    """Static topology (nodes + edges) the client caches in IndexedDB. Includes the current version."""
    g = galaxy_graph(db, current_player)
    g["version"] = galaxy_version(db, current_player)
    return g


@router.get("/ownership")
def read_galaxy_ownership(db: Session = Depends(get_db), current_player=Depends(get_current_player_dep)):
    """Live ownership snapshot (node_id → owner_id) for colouring; refreshed via SSE after the boot fetch."""
    return galaxy_ownership(db, current_player)


@router.get("/appearance")
def read_galaxy_appearance(db: Session = Depends(get_db), current_player=Depends(get_current_player_dep)):
    """Live appearance snapshot (node_id → terraform/cosmetic stats) for the in-map dive globes; refreshed
    via SSE after the boot fetch. Kept out of the cached graph so terraforms show without a re-download."""
    return galaxy_appearance(db, current_player)


@router.get("/sanctuaries")
def read_galaxy_sanctuaries(db: Session = Depends(get_db), current_player=Depends(get_current_player_dep)):
    """Live sanctuary snapshot (node_ids). Kept out of the cached graph so sanctuary toggles show without a
    re-download (drives the chat button + the map's twinkling sanctuary star)."""
    return galaxy_sanctuaries(db, current_player)
