"""Auth service: registration, login, JWT token management."""
import base64
import hashlib
import hmac
import os
import re
import secrets
import time
from typing import Optional

import jwt
from fastapi import HTTPException, status

from game.biology import clamp_bio_to_level
from game.constants import CAPITAL_BALL_COLOR, STARTER_RED_BALL_BONUS
from game.economy import ball_capacity, battery_capacity
from game.galaxy_generation import (
    ensure_planets_available,
    ensure_starter_planet_pair_available,
    starter_planet_pair_candidates,
)
from game.planets import calculate_level, init_planet_timestamps
from models import Planet, Player, Ship, SpaceNode
from repositories.events import record_event
from repositories.inventory import store_balls_to_planet
from repositories.items import get_or_create_base_item
from api.services.player_service import get_player_by_username
from api.services.tutorial_colony_service import ensure_tutorial_colony_planet

SECRET_KEY = os.getenv("JWT_SECRET_KEY", "change_me_in_production")
ALGORITHM = os.getenv("JWT_ALGORITHM", "HS256")
EXPIRE_SECONDS = int(os.getenv("JWT_EXPIRE_HOURS", "72")) * 3600
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
PASSWORD_SCHEME = "pbkdf2_sha256"
PASSWORD_ITERATIONS = 260_000


def _normalize_email(email: str) -> str:
    email = (email or "").strip().lower()
    if not email:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Email is required")
    if not EMAIL_RE.fullmatch(email):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid email")
    return email


def _normalize_optional_email(email: Optional[str]) -> Optional[str]:
    email = (email or "").strip()
    if not email:
        return None
    return _normalize_email(email)


def _normalize_username(username: Optional[str]) -> str:
    username = (username or "").strip()
    if not username:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Username is required")
    if len(username) > 64:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Username must be 64 characters or fewer")
    return username


def _validate_password(password: str) -> str:
    password = password or ""
    if len(password) < 8:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Password must be at least 8 characters")
    return password


def _hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PASSWORD_ITERATIONS)
    salt_b64 = base64.urlsafe_b64encode(salt).decode("ascii").rstrip("=")
    digest_b64 = base64.urlsafe_b64encode(digest).decode("ascii").rstrip("=")
    return f"{PASSWORD_SCHEME}${PASSWORD_ITERATIONS}${salt_b64}${digest_b64}"


def _verify_password(password: str, stored_hash: Optional[str]) -> bool:
    if not stored_hash:
        return False
    try:
        scheme, iterations_raw, salt_b64, digest_b64 = stored_hash.split("$", 3)
        if scheme != PASSWORD_SCHEME:
            return False
        iterations = int(iterations_raw)
        salt = base64.urlsafe_b64decode(salt_b64 + "=" * (-len(salt_b64) % 4))
        expected = base64.urlsafe_b64decode(digest_b64 + "=" * (-len(digest_b64) % 4))
    except (ValueError, TypeError):
        return False
    actual = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iterations)
    return hmac.compare_digest(actual, expected)


def create_token(player_id: int) -> str:
    payload = {
        "sub": str(player_id),
        "iat": int(time.time()),
        "exp": int(time.time()) + EXPIRE_SECONDS,
    }
    return jwt.encode(payload, SECRET_KEY, algorithm=ALGORITHM)


def verify_token(token: str) -> int:
    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
        return int(payload["sub"])
    except jwt.ExpiredSignatureError:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Token expired")
    except jwt.InvalidTokenError:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token")


def _public_unassigned_planet_count(db) -> int:
    return db.query(Planet).filter(
        Planet.owner_id.is_(None),
        Planet.tutorial_owner_id.is_(None),
    ).count()


def _prepare_starter_capital(db, player: Player, planet: Planet, planet_name: str, now: int) -> None:
    planet.owner_id = player.id
    planet.node.name = planet_name
    planet.is_capital = True
    planet.ball_color = CAPITAL_BALL_COLOR
    init_planet_timestamps(planet, now)

    # Let onboarding teach the full biosphere chain from the ground up.
    planet.atmosphere = planet.start_atmosphere = 15
    planet.temperature = planet.start_temperature = 15
    planet.level = calculate_level(planet.atmosphere, planet.temperature)
    planet.grass = planet.plants = planet.trees = planet.herbivores = planet.carnivores = 0
    planet.grass_names = []
    planet.plant_names = []
    planet.tree_names = []
    planet.herbivore_names = []
    planet.carnivore_names = []
    clamp_bio_to_level(planet, planet.level)

    # Starter red-ball head start (58 minutes of base production) so the first
    # colonization (COLONIZE_RED_BALL_COST = 60 minutes) is ~2 minutes of waiting away.
    store_balls_to_planet(db, planet, STARTER_RED_BALL_BONUS, ball_capacity(planet.stability or 0))


def _provision_starter_assets(db, player: Player, planet_name: str) -> None:
    """Assign a capital planet and a starter ship with base modules to a new player."""
    planets_before = _public_unassigned_planet_count(db)
    # The galaxy is unbounded: these always succeed (they grow a new cluster if needed),
    # so there is no "galaxy full" case — they run only for their side effects.
    ensure_planets_available(db)
    ensure_starter_planet_pair_available(db)
    if _public_unassigned_planet_count(db) > planets_before:
        try:
            from api.sse_bus import broadcast
            broadcast("galaxy_updated", {})
        except Exception:
            pass
    now = int(time.time())

    modules = {
        "weapon_id": get_or_create_base_item(db, "Basic Weapon", "weapon"),
        "shields_id": get_or_create_base_item(db, "Basic Shields", "shields"),
        "engine_id": get_or_create_base_item(db, "Basic Engine", "engine"),
        "sensors_id": get_or_create_base_item(db, "Basic Sensors", "sensors"),
        "terraform_id": get_or_create_base_item(db, "Basic Terraformer", "terraform"),
        "generator_id": get_or_create_base_item(db, "Basic Generator", "generator"),
        "battery_id": get_or_create_base_item(db, "Basic Battery", "battery"),
    }
    planet = None
    for capital, tutorial_colony in starter_planet_pair_candidates(db):
        tutorial_reserved = ensure_tutorial_colony_planet(
            db,
            player,
            capital=capital,
            engine_module=modules["engine_id"],
            now=now,
            reserved_colony=tutorial_colony,
        )
        if tutorial_reserved is None:
            continue
        _prepare_starter_capital(db, player, capital, planet_name, now)
        planet = capital
        break

    if planet is None:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Could not provision a starter planet",
        )
    ship = Ship(
        owner_id=player.id,
        name=f"{player.username}'s Ship",
        level=1,
        hold=10000,
        hull=1000,
        hp=1000,
        current_node_id=planet.node_id,
        weapon_id=modules["weapon_id"].id,
        shields_id=modules["shields_id"].id,
        engine_id=modules["engine_id"].id,
        sensors_id=modules["sensors_id"].id,
        terraform_id=modules["terraform_id"].id,
        generator_id=modules["generator_id"].id,
        battery_id=modules["battery_id"].id,
        energy=battery_capacity(modules["battery_id"]),
        last_energy_check=now,
    )
    db.add(ship)


def register_player(
    db,
    username: str,
    password: str,
    planet_name: str,
    email: Optional[str] = None,
) -> tuple[Player, str]:
    email = _normalize_optional_email(email)
    username = _normalize_username(username)
    password = _validate_password(password)
    planet_name = (planet_name or "").strip()
    if not planet_name:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Initial planet name is required")
    if len(planet_name) > 128:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Initial planet name must be 128 characters or fewer")
    if email is not None and db.query(Player).filter(Player.email == email).first() is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Email already registered")
    if get_player_by_username(db, username) is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Username already taken")
    name_taken = (
        db.query(Planet)
        .join(SpaceNode, Planet.node_id == SpaceNode.id)
        .filter(SpaceNode.name == planet_name)
        .first()
    ) is not None
    if name_taken:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Planet name already taken")
    player = Player(username=username, email=email, password_hash=_hash_password(password))
    db.add(player)
    db.flush()
    _provision_starter_assets(db, player, planet_name)
    record_event(db, player.id, "register")
    token = create_token(player.id)
    return player, token


def login_player(db, username: str, password: str) -> tuple[Player, str]:
    username = (username or "").strip()
    if not username:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Username is required")
    player = None
    if EMAIL_RE.fullmatch(username.lower()):
        player = db.query(Player).filter(Player.email == username.lower()).first()
    if player is None and len(username) <= 64:
        player = get_player_by_username(db, username)
    if not player or not _verify_password(password or "", player.password_hash):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid username or password")
    token = create_token(player.id)
    return player, token


def update_profile(
    db,
    player: Player,
    new_email: Optional[str],
    new_password: Optional[str],
    debug_mode: Optional[bool] = None,
) -> Player:
    if new_email is not None:
        new_email = _normalize_email(new_email)
        conflict = db.query(Player).filter(Player.email == new_email, Player.id != player.id).first()
        if conflict:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Email already in use")
        player.email = new_email
    if new_password is not None:
        _validate_password(new_password)
        player.password_hash = _hash_password(new_password)
    if debug_mode is not None and (player.is_owner or player.is_admin):
        player.debug_mode = debug_mode
    db.flush()
    try:
        from api.sse_bus import publish
        publish(player.id, "player", {"id": player.id, "debug_mode": bool(player.debug_mode)})
    except Exception:
        pass
    return player


def get_current_player(db, token: str) -> Optional[Player]:
    player_id = verify_token(token)
    player = db.get(Player, player_id)
    if not player:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Player not found")
    return player
