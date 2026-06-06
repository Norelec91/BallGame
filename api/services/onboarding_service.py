"""Persistent onboarding state helpers."""
import time

from api.services.after_commit import broadcast_after_commit, publish_after_commit
from game.constants import CLAIM_RED_BALL_COST
from models import Planet, Player, Ship
from repositories.inventory import ship_item_qty
from repositories.items import find_or_create_balls_item

ONBOARDING_VERSION = 1
ONBOARDING_HOME_STABILITY_TARGET = 1
_STEP_FIELDS = [
    ("home", "onboarding_home_complete"),
    ("cargo", "onboarding_cargo_complete"),
    ("voyage", "onboarding_voyage_complete"),
    ("claim", "onboarding_claim_complete"),
]
_STEP_INDEX = {name: idx for idx, (name, _) in enumerate(_STEP_FIELDS)}
_PAYLOAD_FIELDS = [
    "onboarding_version",
    "onboarding_home_complete",
    "onboarding_cargo_complete",
    "onboarding_voyage_complete",
    "onboarding_claim_complete",
    "onboarding_completed_at",
]


def onboarding_payload(player: Player) -> dict:
    payload = {"id": player.id}
    for field in _PAYLOAD_FIELDS:
        payload[field] = getattr(player, field)
    return payload


def _publish_onboarding(db, player: Player) -> None:
    try:
        publish_after_commit(db, player.id, "player", onboarding_payload(player))
    except Exception:
        pass


def _active_tutorial_colony(db, player_id: int) -> Planet | None:
    return (
        db.query(Planet)
        .filter(
            Planet.owner_id.is_(None),
            Planet.tutorial_owner_id == player_id,
        )
        .order_by(Planet.id.asc())
        .first()
    )


def release_private_tutorial_colonies(db, player_id: int) -> bool:
    """Make any leftover unclaimed tutorial colonies public once onboarding is done."""
    planets = (
        db.query(Planet)
        .filter(
            Planet.owner_id.is_(None),
            Planet.tutorial_owner_id == player_id,
        )
        .all()
    )
    if not planets:
        return False
    for planet in planets:
        planet.tutorial_owner_id = None
    try:
        broadcast_after_commit(db, "galaxy_updated", {})
    except Exception:
        pass
    return True


def mark_onboarding_step_complete(db, player_id: int, step: str, *, publish: bool = True) -> Player | None:
    player = db.get(Player, player_id)
    if player is None:
        return None

    changed = False
    if (player.onboarding_version or 0) < ONBOARDING_VERSION:
        player.onboarding_version = ONBOARDING_VERSION
        changed = True

    idx = _STEP_INDEX[step]
    for _, field in _STEP_FIELDS[:idx + 1]:
        if not getattr(player, field, False):
            setattr(player, field, True)
            changed = True

    if step == "claim" and player.onboarding_completed_at is None:
        player.onboarding_completed_at = int(time.time())
        changed = True
    if step == "claim":
        release_private_tutorial_colonies(db, player_id)

    if changed and publish:
        _publish_onboarding(db, player)
    return player


def mark_onboarding_home_if_ready(db, ship: Ship, planet: Planet) -> Player | None:
    if planet.owner_id != ship.owner_id or not planet.is_capital or (planet.stability or 0) < ONBOARDING_HOME_STABILITY_TARGET:
        return None
    return mark_onboarding_step_complete(db, ship.owner_id, "home")


def mark_onboarding_cargo_if_ready(db, ship: Ship, *, publish: bool = True) -> Player | None:
    red_balls = find_or_create_balls_item(db, "red")
    if ship_item_qty(db, ship, red_balls) < CLAIM_RED_BALL_COST:
        return None
    return mark_onboarding_step_complete(db, ship.owner_id, "cargo", publish=publish)


def mark_onboarding_voyage_if_arrived(db, ship: Ship, *, publish: bool = True) -> Player | None:
    if ship.arrival_epoch_seconds != 0:
        return None
    colony = _active_tutorial_colony(db, ship.owner_id)
    if colony is None or colony.node_id != ship.current_node_id:
        return None
    return mark_onboarding_step_complete(db, ship.owner_id, "voyage", publish=publish)
