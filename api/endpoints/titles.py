"""Title catalog endpoint — the shared list of titles the game owner can award. Per-player assignment
routes live under /players/{id}/titles (api/endpoints/players.py)."""
from fastapi import APIRouter, Depends, HTTPException, status

from api.database import get_db
from api.endpoints._deps import delete_or_404, get_current_player_dep
from api.schemas.titles import TitleResponse
from api.services import title_service
from sqlalchemy.orm import Session

router = APIRouter(prefix="/titles", tags=["titles"])


@router.get("/", response_model=list[TitleResponse])
def list_titles(db: Session = Depends(get_db), _current_player=Depends(get_current_player_dep)):
    """The whole title catalog — feeds the owner's 'choose an existing title' picker."""
    return title_service.catalog(db)


@router.delete("/{title_id}", status_code=204)
def delete_title(title_id: int, db: Session = Depends(get_db), current_player=Depends(get_current_player_dep)):
    """Delete a title from the catalog (and from everyone holding it, via FK cascade). Game owner only."""
    if not (current_player.is_admin or current_player.is_owner):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Game owner only")
    delete_or_404(title_service.delete_catalog_title(db, title_id), "Title not found")
    return None
