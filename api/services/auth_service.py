"""Auth service: registration, login, JWT token management."""
import base64
import hashlib
import hmac
import os
import random
import secrets
import time
from typing import Optional

import jwt
from fastapi import HTTPException, status
from dotenv import load_dotenv

from game.biology import clamp_bio_to_level
from game.constants import BASIC_ENGINE_BONUS, CAPITAL_BALL_COLOR, PLAYER_COLORS, STARTER_BALL_BONUS
from game.economy import ball_capacity, battery_capacity
from game.galaxy_generation import (
    ensure_free_planet_buffer,
    generate_planet,
    pick_unassigned_planet,
)
from game.npc_players import is_reserved_planet_name
from game.planets import calculate_level, init_planet_timestamps
from models import ItemCatalog, Planet, Player, Ship, SpaceNode
from repositories.events import record_event
from repositories.inventory import store_balls_to_planet
from repositories.items import get_or_create_base_item
from api.services.after_commit import broadcast_after_commit
from api.services.telegram_announce_service import announce
from api.announcement_messages import player_joined
from api.schemas.limits import (
    PASSWORD_MAX_LENGTH,
    PLANET_NAME_MAX_LENGTH,
    USERNAME_FORBIDDEN_CHARS,
    USERNAME_MAX_LENGTH,
)
from api.services.player_service import get_player_by_username

load_dotenv()


def _required_secret_key() -> str:
    key = (os.getenv("JWT_SECRET_KEY") or "").strip()
    if not key or key in {"change_me_in_production", "change_this_secret_key"}:
        raise RuntimeError("JWT_SECRET_KEY must be set to a strong non-placeholder value")
    return key


def _jwt_algorithm() -> str:
    algorithm = os.getenv("JWT_ALGORITHM", "HS256")
    if algorithm not in {"HS256", "HS384", "HS512"}:
        raise RuntimeError("JWT_ALGORITHM must be one of HS256, HS384, or HS512")
    return algorithm


SECRET_KEY = _required_secret_key()
ALGORITHM = _jwt_algorithm()
EXPIRE_SECONDS = int(os.getenv("JWT_EXPIRE_HOURS", "720")) * 3600
# Sliding renewal: reissue a token once it is past the halfway point of its lifetime, so
# an active session always carries a valid token well before the old one expires.
REFRESH_THRESHOLD_SECONDS = EXPIRE_SECONDS // 2
PASSWORD_SCHEME = "pbkdf2_sha256"
PASSWORD_ITERATIONS = 260_000


def _normalize_username(username: Optional[str]) -> str:
    username = (username or "").strip()
    if not username:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Username is required")
    if len(username) > USERNAME_MAX_LENGTH:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"Username must be {USERNAME_MAX_LENGTH} characters or fewer")
    bad = sorted({c for c in username if c in USERNAME_FORBIDDEN_CHARS})
    if bad:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Username cannot contain {' '.join(repr(c) for c in bad)}",
        )
    return username


def _validate_password(password: str) -> str:
    password = password or ""
    if len(password) < 8:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Password must be at least 8 characters")
    if len(password) > PASSWORD_MAX_LENGTH:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Password must be {PASSWORD_MAX_LENGTH} characters or fewer",
        )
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


def refresh_token_if_stale(token: str) -> Optional[str]:
    """Return a freshly minted token when the current one is past the halfway point of its
    lifetime, else None. The caller has already validated the token (get_current_player), so
    a decode problem here just means 'no refresh' rather than an error."""
    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
    except jwt.InvalidTokenError:
        return None
    expires_at = int(payload.get("exp", 0))
    if expires_at - int(time.time()) >= REFRESH_THRESHOLD_SECONDS:
        return None
    return create_token(int(payload["sub"]))


# Base ship modules every new player starts with, keyed by ship slot. These are shared
# global catalog rows, so after the very first registration they already exist.
BASE_MODULES = {
    "weapon": "Basic Weapon",
    "shields": "Basic Shields",
    "engine": "Basic Engine",
    "sensors": "Basic Sensors",
    "terraform": "Basic Terraformer",
    "generator": "Basic Generator",
    "battery": "Basic Battery",
}

STARTER_CLIMATE_EXTREMES = (0, 100)


def _starter_climate_extreme(value: int | None) -> int:
    """Keep normal generated planet climate, falling back to a standard extreme."""
    return value if value in STARTER_CLIMATE_EXTREMES else random.choice(STARTER_CLIMATE_EXTREMES)


def _broadcast_galaxy_updated(db=None) -> None:
    """Best-effort SSE nudge so connected clients refresh the galaxy map."""
    try:
        broadcast_after_commit(db, "galaxy_updated", {})
    except Exception:
        pass


def _load_base_modules(db) -> dict:
    """Fetch the base ship modules in a single query, creating any that are missing."""
    existing = {
        item.name: item
        for item in db.query(ItemCatalog).filter(ItemCatalog.name.in_(BASE_MODULES.values())).all()
    }
    modules = {}
    for slot, name in BASE_MODULES.items():
        # Every base module (engine included) begins at bonus 1 (BASIC_ENGINE_BONUS; see migration 0009).
        bonus = BASIC_ENGINE_BONUS if slot == "engine" else 1
        modules[slot] = existing.get(name) or get_or_create_base_item(db, name, slot, bonus=bonus)
    return modules


def _prepare_starter_capital(db, player: Player, planet: Planet, planet_name: str, now: int) -> None:
    planet.owner_id = player.id
    planet.node.name = planet_name
    planet.is_capital = True
    planet.ball_color = CAPITAL_BALL_COLOR
    init_planet_timestamps(planet, now)

    # Starter capitals follow normal planet generation: each climate axis begins
    # at an extreme, leaving the player to tune it inward.
    planet.atmosphere = planet.start_atmosphere = _starter_climate_extreme(planet.atmosphere)
    planet.temperature = planet.start_temperature = _starter_climate_extreme(planet.temperature)
    planet.level = calculate_level(planet.atmosphere, planet.temperature)
    planet.grass = planet.plants = planet.trees = planet.herbivores = planet.carnivores = 0
    planet.grass_names = []
    planet.plant_names = []
    planet.tree_names = []
    planet.herbivore_names = []
    planet.carnivore_names = []
    clamp_bio_to_level(planet, planet.level)

    # Starter head start of the capital's own (gray) balls — a full 60 minutes of base production — so
    # the planet already holds CLAIM_BALL_COST and the first claim needs no waiting.
    store_balls_to_planet(db, planet, STARTER_BALL_BONUS, ball_capacity(planet.level or 0))


def _provision_starter_assets(db, player: Player, planet_name: str) -> None:
    """Assign a capital planet and a starter ship with base modules to a new player."""
    # The galaxy is unbounded: the buffer top-up always succeeds (it mints fresh planets if needed),
    # so there is no "galaxy full" case.
    if ensure_free_planet_buffer(db):
        _broadcast_galaxy_updated(db)
    now = int(time.time())
    modules = _load_base_modules(db)

    # Claim a free planet as the capital. pick_unassigned_planet locks only unlocked free rows; if a
    # concurrent registration holds every one, mint a fresh planet (created in this session, no contention).
    capital = pick_unassigned_planet(db)
    if capital is None:
        capital = generate_planet(db)
        _broadcast_galaxy_updated(db)

    _prepare_starter_capital(db, player, capital, planet_name, now)

    ship = Ship(
        owner_id=player.id,
        name=f"{player.username}'s Ship",
        level=1,
        hold=20000,
        hull=1000,
        hp=1000,
        current_node_id=capital.node_id,
        weapon_id=modules["weapon"].id,
        shields_id=modules["shields"].id,
        engine_id=modules["engine"].id,
        sensors_id=modules["sensors"].id,
        terraform_id=modules["terraform"].id,
        generator_id=modules["generator"].id,
        battery_id=modules["battery"].id,
        energy=battery_capacity(modules["battery"]),
        last_energy_check=now,
    )
    db.add(ship)


def _planet_name_in_use(db, name: str) -> bool:
    """Whether a named planet already carries this exact (case-sensitive) name."""
    return (
        db.query(Planet)
        .join(SpaceNode, Planet.node_id == SpaceNode.id)
        .filter(SpaceNode.name == name)
        .first()
    ) is not None


def _default_planet_name(db, username: str) -> str:
    """A unique default capital name for a registering player: "<username>'s Planet" (clamped to the max
    length), with a numeric suffix if that exact name is somehow already taken."""
    suffix = "'s Planet"
    base = f"{username}{suffix}"
    if len(base) > PLANET_NAME_MAX_LENGTH:
        base = f"{username[:PLANET_NAME_MAX_LENGTH - len(suffix)]}{suffix}"
    name, n = base, 2
    while _planet_name_in_use(db, name):
        tail = f" {n}"
        name = base[:PLANET_NAME_MAX_LENGTH - len(tail)] + tail
        n += 1
    return name


def register_player(
    db,
    username: str,
    password: str,
    planet_name: Optional[str] = None,
) -> tuple[Player, str]:
    username = _normalize_username(username)
    password = _validate_password(password)
    planet_name = (planet_name or "").strip()
    if not planet_name:
        # Blank → assign a default so the player doesn't have to name a planet to sign up.
        planet_name = _default_planet_name(db, username)
    if len(planet_name) > PLANET_NAME_MAX_LENGTH:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"Initial planet name must be {PLANET_NAME_MAX_LENGTH} characters or fewer")
    if is_reserved_planet_name(planet_name):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"Name '{planet_name}' is reserved")
    if get_player_by_username(db, username) is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Username already taken")
    if _planet_name_in_use(db, planet_name):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Planet name already taken")
    player = Player(username=username, password_hash=_hash_password(password))
    db.add(player)
    db.flush()
    _provision_starter_assets(db, player, planet_name)
    record_event(db, player.id, "register")
    announce(db, player_joined(player.username))
    token = create_token(player.id)
    return player, token


def login_player(db, username: str, password: str) -> tuple[Player, str]:
    username = (username or "").strip()
    if not username:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Username is required")
    player = None
    if len(username) <= USERNAME_MAX_LENGTH:
        player = get_player_by_username(db, username)
    if not player or not _verify_password(password or "", player.password_hash):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid username or password")
    token = create_token(player.id)
    return player, token


def update_profile(
    db,
    player: Player,
    new_password: Optional[str],
    color_index: Optional[int] = None,
    set_color: bool = False,
) -> Player:
    if new_password is not None:
        _validate_password(new_password)
        player.password_hash = _hash_password(new_password)
    if set_color:
        if color_index is not None and not (1 <= color_index <= len(PLAYER_COLORS)):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Color must be between 1 and {len(PLAYER_COLORS)}",
            )
        player.color_index = color_index
    db.flush()
    return player


def get_current_player(db, token: str) -> Optional[Player]:
    player_id = verify_token(token)
    player = db.get(Player, player_id)
    if not player:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Player not found")
    return player
