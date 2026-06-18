"""Title catalog endpoint — the shared list of titles the game owner can award. Per-player assignment
routes live under /players/{id}/titles (api/endpoints/players.py)."""
from fastapi import APIRouter, Depends

from api.database import get_db
from api.endpoints._deps import get_current_player_dep
from api.schemas.titles import TitleResponse
from api.services import title_service
from sqlalchemy.orm import Session

router = APIRouter(prefix="/titles", tags=["titles"])


@router.get("/", response_model=list[TitleResponse])
def list_titles(db: Session = Depends(get_db), _current_player=Depends(get_current_player_dep)):
    """The whole title catalog — feeds the owner's 'choose an existing title' picker."""
    return title_service.catalog(db)
