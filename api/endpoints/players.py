"""Player endpoints."""
from fastapi import APIRouter, Depends, HTTPException, Query, status

from api.database import get_db
from api.endpoints._deps import delete_or_404, ensure_unique, get_current_player_dep, list_response, or_404, require_admin
from api.schemas.player import (
    PlayerResponse, PlayerCreate, PlayerUpdate, PlayerListResponse,
    LeaderboardEntry, LeaderboardResponse,
)
from api.services.player_service import (
    get_player_by_id,
    get_player_by_username,
    get_all_players,
    create_player,
    update_player,
    delete_player,
    count_players,
)
from models import Player
from sqlalchemy.orm import Session

router = APIRouter(prefix="/players", tags=["players"])


@router.get("/", response_model=PlayerListResponse)
def list_players(
    skip: int = Query(0, ge=0),
    limit: int = Query(100, le=1000),
    db: Session = Depends(get_db),
):
    players = get_all_players(db, skip=skip, limit=limit)
    total = count_players(db)
    return list_response(PlayerListResponse, "players", players, total)


@router.get("/leaderboard", response_model=LeaderboardResponse)
def get_leaderboard(limit: int = Query(10000, le=10000), db: Session = Depends(get_db)):
    players = (
        db.query(Player)
        .order_by(Player.ascension.desc())
        .limit(limit)
        .all()
    )
    entries = [
        LeaderboardEntry(
            rank=i + 1,
            player_id=p.id,
            username=p.username,
            ascension=p.ascension or 0,
        )
        for i, p in enumerate(players)
    ]
    return LeaderboardResponse(entries=entries)


@router.get("/{player_id}", response_model=PlayerResponse)
def read_player(player_id: int, db: Session = Depends(get_db)):
    return or_404(get_player_by_id(db, player_id), "Player not found")


@router.post("/", response_model=PlayerResponse, status_code=201)
def create_new_player(player: PlayerCreate, db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_unique(get_player_by_username(db, player.username), "Username already taken")
    return create_player(db, player.model_dump())


@router.put("/{player_id}", response_model=PlayerResponse)
def update_existing_player(
    player_id: int,
    player_update: PlayerUpdate,
    db: Session = Depends(get_db),
    current_player=Depends(get_current_player_dep),
):
    if current_player.id != player_id and not (current_player.is_admin or current_player.is_owner):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not authorized")
    return or_404(update_player(db, player_id, player_update.model_dump(exclude_unset=True)), "Player not found")


@router.delete("/{player_id}", status_code=204)
def delete_existing_player(
    player_id: int,
    db: Session = Depends(get_db),
    current_player=Depends(get_current_player_dep),
):
    if current_player.id != player_id and not (current_player.is_admin or current_player.is_owner):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not authorized")
    delete_or_404(delete_player(db, player_id), "Player not found")
    return None
