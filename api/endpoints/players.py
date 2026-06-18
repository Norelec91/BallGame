"""Player endpoints."""
from fastapi import APIRouter, Depends, HTTPException, Query, status

from api.database import get_db
from api.endpoints._deps import delete_or_404, ensure_unique, get_current_player_dep, list_response, or_404, require_admin
from api.schemas.limits import USERNAME_MAX_LENGTH
from api.schemas.player import (
    PlayerResponse, PlayerCreate, PlayerUpdate, PlayerListResponse,
    LeaderboardEntry, LeaderboardResponse, PlayerPublicResponse,
    NpcRelationshipsResponse,
)
from api.schemas.titles import AssignTitleRequest, PlayerTitleResponse
from api.services import title_service
from api.services.player_service import (
    get_player_by_id,
    get_player_by_username,
    get_all_players,
    create_player,
    update_player,
    delete_player,
    count_players,
)
from api.services.relationship_service import relationships_payload
from game.constants import PLAYER_COLORS
from models import Player
from sqlalchemy.orm import Session

router = APIRouter(prefix="/players", tags=["players"])


@router.get("/", response_model=PlayerListResponse)
def list_players(
    skip: int = Query(0, ge=0),
    limit: int = Query(100, le=1000),
    db: Session = Depends(get_db),
    _current_player=Depends(get_current_player_dep),
):
    players = get_all_players(db, skip=skip, limit=limit)
    total = count_players(db)
    return list_response(PlayerListResponse, "players", players, total)


@router.get("/leaderboard", response_model=LeaderboardResponse)
def get_leaderboard(limit: int = Query(10000, le=10000), db: Session = Depends(get_db)):
    players = (
        db.query(Player)
        .filter(Player.id > 0)   # NPCs live in the negative id space — never list them on the leaderboard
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
            doronzo_planets_conquered=p.doronzo_planets_conquered or 0,
        )
        for i, p in enumerate(players)
    ]
    return LeaderboardResponse(entries=entries)


@router.get("/{player_id}/relationships", response_model=NpcRelationshipsResponse)
def read_player_relationships(player_id: int, db: Session = Depends(get_db), _current_player=Depends(get_current_player_dep)):
    """The player's standing with every hostile NPC (effective value + hostile flag)."""
    player = or_404(get_player_by_id(db, player_id), "Player not found")
    return NpcRelationshipsResponse(relationships=relationships_payload(db, player))


@router.get("/{player_id}/titles", response_model=list[PlayerTitleResponse])
def read_player_titles(player_id: int, db: Session = Depends(get_db), _current_player=Depends(get_current_player_dep)):
    """The titles a player holds (text + creation/obtained dates). Public to any authenticated player."""
    or_404(get_player_by_id(db, player_id), "Player not found")
    return title_service.player_titles(db, player_id)


@router.post("/{player_id}/titles", response_model=PlayerTitleResponse, status_code=201)
def add_player_title(
    player_id: int,
    body: AssignTitleRequest,
    db: Session = Depends(get_db),
    current_player=Depends(get_current_player_dep),
):
    """Assign a title to a player (creating the catalog entry if new). Game owner only."""
    if not (current_player.is_admin or current_player.is_owner):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Game owner only")
    or_404(get_player_by_id(db, player_id), "Player not found")
    return title_service.assign(db, player_id, body.text)


@router.delete("/{player_id}/titles/{title_id}", status_code=204)
def remove_player_title_route(
    player_id: int,
    title_id: int,
    db: Session = Depends(get_db),
    current_player=Depends(get_current_player_dep),
):
    """Remove a title from a player (the catalog entry is kept). Game owner only."""
    if not (current_player.is_admin or current_player.is_owner):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Game owner only")
    delete_or_404(title_service.remove(db, player_id, title_id), "Title not found on player")
    return None


@router.get("/{player_id}", response_model=PlayerPublicResponse)
def read_player(player_id: int, db: Session = Depends(get_db), _current_player=Depends(get_current_player_dep)):
    return PlayerPublicResponse.model_validate(or_404(get_player_by_id(db, player_id), "Player not found"))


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
    update_data = player_update.model_dump(exclude_unset=True)
    if "is_admin" in update_data and not (current_player.is_admin or current_player.is_owner):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only admins can change player privileges")
    if "username" in update_data:
        username = (update_data["username"] or "").strip()
        if not username:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Username is required")
        if len(username) > USERNAME_MAX_LENGTH:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"Username must be {USERNAME_MAX_LENGTH} characters or fewer")
        update_data["username"] = username
        existing = get_player_by_username(db, username)
        if existing and existing.id != player_id:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Username already taken")
    if "telegram_username" in update_data and update_data["telegram_username"] is not None:
        telegram_username = update_data["telegram_username"].strip()
        if len(telegram_username) > USERNAME_MAX_LENGTH:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"Telegram username must be {USERNAME_MAX_LENGTH} characters or fewer")
        update_data["telegram_username"] = telegram_username or None
    if "color_index" in update_data and update_data["color_index"] is not None:
        color_index = update_data["color_index"]
        if not (1 <= color_index <= len(PLAYER_COLORS)):
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"Color must be between 1 and {len(PLAYER_COLORS)}")
    return or_404(update_player(db, player_id, update_data), "Player not found")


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
