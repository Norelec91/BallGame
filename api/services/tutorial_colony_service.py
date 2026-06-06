"""Private tutorial colony provisioning."""
import math
import time
from typing import Optional

from game.constants import TRAVEL_SECS_PER_UNIT
from models import Event, ItemCatalog, NodeConnection, Planet, Player, Ship, SpaceNode
from repositories.items import get_or_create_base_item
from api.services.after_commit import broadcast_after_commit
from api.services.onboarding_service import release_private_tutorial_colonies

TUTORIAL_COLONY_TRAVEL_SECONDS = 10 * 60


def _first_owned_planet(db, player_id: int) -> Optional[Planet]:
    owned = (
        db.query(Planet)
        .join(SpaceNode, Planet.node_id == SpaceNode.id)
        .filter(Planet.owner_id == player_id)
        .order_by(Planet.is_capital.desc(), Planet.id.asc())
        .all()
    )
    return owned[0] if len(owned) == 1 else None


def _active_tutorial_colony(db, player_id: int) -> Optional[Planet]:
    return (
        db.query(Planet)
        .filter(
            Planet.tutorial_owner_id == player_id,
            Planet.owner_id.is_(None),
        )
        .first()
    )


def _engine_module_for_tutorial(db, player_id: int, fallback=None):
    if fallback is not None:
        return fallback
    ship = db.query(Ship).filter(Ship.owner_id == player_id).order_by(Ship.id.asc()).first()
    if ship and ship.engine_id:
        module = db.get(ItemCatalog, ship.engine_id)
        if module is not None:
            return module
    return get_or_create_base_item(db, "Basic Engine", "engine")


def _first_move_recorded(db, player_id: int) -> bool:
    return db.query(Event.id).filter(
        Event.player_id == player_id,
        Event.event_type == "first_move",
    ).first() is not None


def _tutorial_travel_weight(engine_module) -> int:
    speed = max(1, int(engine_module.bonus or 1))
    return max(1, math.ceil(TUTORIAL_COLONY_TRAVEL_SECONDS * speed / TRAVEL_SECS_PER_UNIT))


def _ensure_tutorial_connection(db, capital: Planet, colony: Planet, travel_weight: int) -> None:
    if capital.node_id == colony.node_id:
        return
    a, b = sorted((capital.node_id, colony.node_id))
    connection = (
        db.query(NodeConnection)
        .filter(NodeConnection.node_a_id == a, NodeConnection.node_b_id == b)
        .with_for_update()
        .first()
    )
    if connection is None:
        db.add(NodeConnection(node_a_id=a, node_b_id=b, weight=travel_weight))
    else:
        connection.weight = travel_weight


def _reserve_tutorial_colony_planet(
    db,
    player: Player,
    capital: Planet,
    colony: Planet,
    engine_module,
    now: int,
) -> Optional[Planet]:
    if colony.owner_id is not None or colony.tutorial_owner_id is not None:
        return None
    if colony.node is None or capital.node is None:
        return None
    if colony.node_id == capital.node_id:
        return None

    colony.owner_id = None
    colony.tutorial_owner_id = player.id
    colony.is_capital = False
    colony.node.name = ""
    colony.last_decay_check = now
    _ensure_tutorial_connection(db, capital, colony, _tutorial_travel_weight(engine_module))
    db.flush()
    try:
        broadcast_after_commit(db, "galaxy_updated", {})
    except Exception:
        pass
    return colony


def reserve_new_player_tutorial_colony(
    db,
    player: Player,
    capital: Planet,
    colony: Planet,
    engine_module,
    now: int,
) -> Optional[Planet]:
    """Reserve `colony` as a freshly registered player's private tutorial target.

    Registration creates the player and its capital in the same transaction, so the
    re-entrancy guards in ensure_tutorial_colony_planet (player FOR UPDATE, onboarding /
    first-move checks) cannot trip and are skipped here. Only the neutral, unclaimed
    reservation rules in _reserve_tutorial_colony_planet apply.
    """
    return _reserve_tutorial_colony_planet(db, player, capital, colony, engine_module, now)


def _public_unassigned_planet(db, capital: Planet) -> Optional[Planet]:
    return (
        db.query(Planet)
        .filter(
            Planet.owner_id.is_(None),
            Planet.tutorial_owner_id.is_(None),
            Planet.node_id != capital.node_id,
        )
        .with_for_update(skip_locked=True)
        .first()
    )


def ensure_tutorial_colony_planet(
    db,
    player: Player,
    *,
    capital: Planet = None,
    engine_module=None,
    now: int = None,
    reserved_colony: Planet = None,
) -> Optional[Planet]:
    """Reserve an existing public planet as the private tutorial target."""
    locked_player = (
        db.query(Player)
        .filter(Player.id == player.id)
        .with_for_update()
        .one_or_none()
    )
    if locked_player is None:
        return None
    if locked_player.onboarding_completed_at is not None or locked_player.onboarding_claim_complete:
        release_private_tutorial_colonies(db, locked_player.id)
        return None

    existing = _active_tutorial_colony(db, locked_player.id)
    if existing is not None:
        return existing
    if _first_move_recorded(db, locked_player.id):
        return None

    home = capital or _first_owned_planet(db, locked_player.id)
    if home is None:
        return None

    module = _engine_module_for_tutorial(db, locked_player.id, fallback=engine_module)
    now = now or int(time.time())
    if reserved_colony is not None:
        return _reserve_tutorial_colony_planet(db, locked_player, home, reserved_colony, module, now)

    public_colony = _public_unassigned_planet(db, home)
    if public_colony is None:
        return None
    return _reserve_tutorial_colony_planet(db, locked_player, home, public_colony, module, now)
