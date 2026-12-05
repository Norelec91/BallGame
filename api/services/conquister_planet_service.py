"""TheConquister37: the special throne planet, ported from the former Telegram "king of the hill" game.

One ship at a time holds the throne. A ship that STOPS on the planet's node (end of a voyage or a jump,
not a hop passed through) takes it: it draws a random ball colour (BALL_COLOR_WEIGHTS) and earns
CONQUISTER_BALLS_PER_SECOND of it for as long as it stays. The earnings are paid into the ship hold
only when it leaves — sailing or jumping away, or being driven out by the next ship to arrive, which
sends it back where it came from (the start of its voyage or of its jump; a neighbouring node if that
is gone). Whatever does not fit in the free hold is lost. A holder that is
destroyed or deleted forfeits its earnings.

Every entry, kick and departure is announced publicly (Telegram + IRC) with the former bot's wording.

The planet is a sanctuary (no combat at the node) owned by a system player (CONQUISTER_PLAYER_ID), so
it can never be claimed, conquered or handed out at registration; terraforming, species and the
sanctuary toggle are refused on it (is_conquister_planet). Every player gets it as a default waypoint.
"""
import logging
import random
import time
from typing import Optional

from fastapi import HTTPException

from game.constants import (
    BALL_COLOR_WEIGHTS,
    BALL_COLORS,
    CONQUISTER_BALLS_PER_SECOND,
    CONQUISTER_NAME,
    CONQUISTER_PLAYER_ID,
)
from game.planets import calculate_level
from models import ConquisterThrone, NodeConnection, Planet, Player, Ship, SpaceNode
from api import announcement_messages as ann
from api import notification_messages as msg
from api.services.concurrency import lock_ship
from api.services.telegram_announce_service import announce
from repositories.inventory import adjust_ship_item
from repositories.items import find_or_create_balls_item
from repositories.notifications import add_notification
from repositories.ships import used_hold

logger = logging.getLogger(__name__)

_THRONE_ID = 1


# ── setup ──────────────────────────────────────────────────────────────────────────────────────────
def ensure_conquister_planet(db=None) -> None:
    """Startup: make sure the system player, the planet and the throne row exist. Idempotent."""
    if db is None:
        from database import get_db
        with get_db() as owned_db:
            return ensure_conquister_planet(owned_db)
    from game.galaxy_generation import generate_planet

    if db.get(Player, CONQUISTER_PLAYER_ID) is None:
        db.add(Player(id=CONQUISTER_PLAYER_ID, username=CONQUISTER_NAME, is_owner=False,
                      is_admin=False, combat_unlocked=True))
        db.flush()
    throne = db.get(ConquisterThrone, _THRONE_ID)
    if throne is None:
        throne = ConquisterThrone(id=_THRONE_ID)
        db.add(throne)
    planet = db.query(Planet).filter(Planet.node_id == throne.node_id).one_or_none() if throne.node_id else None
    if planet is None:
        planet = generate_planet(db)
        db.get(SpaceNode, planet.node_id).name = CONQUISTER_NAME
        throne.node_id = planet.node_id
        throne.holder_ship_id = throne.holder_player_id = throne.since = throne.ball_color = None
        logger.info("Created %s on node %d", CONQUISTER_NAME, planet.node_id)
    # Keep its identity pinned on every start: owned by the system player, a sanctuary, a perfect world.
    planet.owner_id = CONQUISTER_PLAYER_ID
    planet.is_sanctuary = True
    planet.atmosphere = planet.temperature = 50
    planet.level = calculate_level(50, 50)
    db.flush()


def _throne(db, lock: bool = False) -> Optional[ConquisterThrone]:
    q = db.query(ConquisterThrone).filter(ConquisterThrone.id == _THRONE_ID)
    return (q.with_for_update() if lock else q).one_or_none()


def conquister_node_id(db) -> Optional[int]:
    throne = _throne(db)
    return throne.node_id if throne else None


def is_conquister_planet(db, planet: Planet) -> bool:
    return planet is not None and planet.owner_id == CONQUISTER_PLAYER_ID


def require_not_conquister(db, planet: Planet, verb: str) -> None:
    """Refuse an action that would change TheConquister37 (terraform, species, sanctuary toggle)."""
    if is_conquister_planet(db, planet):
        raise HTTPException(status_code=400, detail=f"Cannot {verb} {CONQUISTER_NAME}")


# ── throne ─────────────────────────────────────────────────────────────────────────────────────────
def _ball_label(db, color: str) -> tuple[str, str]:
    """(English colour word, emoji) for messages, e.g. ("gray", "🔘")."""
    item = find_or_create_balls_item(db, color)
    parts = (item.name or "").split()
    return color, (parts[-1] if parts else color)


def _pay_out(db, throne: ConquisterThrone, ship: Ship, now: int) -> tuple[int, int, str]:
    """Credit the holder's earnings into its hold (capped by free space). Returns (earned, credited,
    colour)."""
    color = throne.ball_color or "gray"
    earned = max(0, now - int(throne.since or now)) * CONQUISTER_BALLS_PER_SECOND
    credited = min(earned, max(0, (ship.hold or 0) - used_hold(db, ship)))
    if credited > 0:
        adjust_ship_item(db, ship, find_or_create_balls_item(db, color), credited)
    return earned, credited, color


def _clear(throne: ConquisterThrone) -> None:
    throne.holder_ship_id = throne.holder_player_id = throne.since = throne.ball_color = None
    throne.return_node_id = None


def _docked_at(ship: Optional[Ship], node_id: int) -> bool:
    return ship is not None and ship.current_node_id == node_id and (ship.arrival_epoch_seconds or 0) == 0


def _neighbour(db, node_id: int) -> Optional[int]:
    row = (
        db.query(NodeConnection)
        .filter((NodeConnection.node_a_id == node_id) | (NodeConnection.node_b_id == node_id))
        .order_by(NodeConnection.weight.asc())
        .first()
    )
    if row is None:
        return None
    return row.node_b_id if row.node_a_id == node_id else row.node_a_id


def _publish_ship(db, ship: Ship) -> None:
    try:
        from api.services.after_commit import publish_after_commit
        from api.services.tick_service import _ship_payload
        if ship.owner_id:
            publish_after_commit(db, ship.owner_id, "ship", _ship_payload(db, ship))
    except Exception:
        pass


def release_if_left(db, now: Optional[int] = None) -> None:
    """Pay out and free the throne when its holder is no longer docked there (it sailed or jumped
    away). A holder that no longer exists forfeits. Called after moves/jumps and on every tick."""
    throne = _throne(db, lock=True)
    if throne is None or throne.holder_ship_id is None or throne.node_id is None:
        return
    now = int(time.time()) if now is None else now
    ship = lock_ship(db, throne.holder_ship_id)
    if ship is None or ship.owner_id != throne.holder_player_id:
        _clear(throne)
        return
    if _docked_at(ship, throne.node_id):
        return
    earned, credited, color = _pay_out(db, throne, ship, now)
    _clear(throne)
    add_notification(db, ship.owner_id, msg.conquister_left(ship.name, CONQUISTER_NAME, credited, earned, color))
    _publish_ship(db, ship)
    owner = db.get(Player, ship.owner_id)
    if owner is not None:
        announce(db, ann.conquister_left(owner.username, CONQUISTER_NAME, credited, _ball_label(db, color)[1]))


def _return_node(db, throne: ConquisterThrone) -> Optional[int]:
    """Where a kicked holder goes: where it came from, or a neighbouring node if that is unknown/gone."""
    back = throne.return_node_id
    if back is not None and back != throne.node_id and db.get(SpaceNode, back) is not None:
        return back
    return _neighbour(db, throne.node_id)


def on_ship_stopped(db, ship: Ship, now: Optional[int] = None, came_from: Optional[int] = None) -> None:
    """A ship came to rest on a node (end of a voyage or a jump). If that node is TheConquister37, the
    ship takes the throne, driving out (and paying) any previous holder, who is sent back where it came
    from. `came_from` is the jump origin; for a voyage it is the ship's voyage_origin_node_id. A no-op
    elsewhere."""
    throne = _throne(db, lock=True)
    if throne is None or throne.node_id is None or ship is None or ship.current_node_id != throne.node_id:
        return
    if not ship.owner_id or throne.holder_ship_id == ship.id:
        return
    now = int(time.time()) if now is None else now
    release_if_left(db, now)   # an old holder that already left is paid first, without a kick
    newcomer = db.get(Player, ship.owner_id)
    name = newcomer.username if newcomer else "?"

    kicked_text = None
    if throne.holder_ship_id is not None:
        old = lock_ship(db, throne.holder_ship_id)
        if old is not None:
            earned, credited, color = _pay_out(db, throne, old, now)
            out = _return_node(db, throne)
            if out is not None:
                old.current_node_id = out
                old.destination_node_id = out
                old.next_hop_node_id = None
            old_owner = db.get(Player, old.owner_id)
            out_node = db.get(SpaceNode, out) if out is not None else None
            add_notification(db, old.owner_id, msg.conquister_kicked(
                old.name, CONQUISTER_NAME, name, credited, earned, color,
                (out_node.name or f"node #{out_node.id}") if out_node else None))
            _publish_ship(db, old)
            if old_owner is not None:
                kicked_text = ann.conquister_kicked(name, old_owner.username, CONQUISTER_NAME, credited, _ball_label(db, color)[1])

    color = random.choices(BALL_COLORS, weights=BALL_COLOR_WEIGHTS, k=1)[0]
    throne.holder_ship_id = ship.id
    throne.holder_player_id = ship.owner_id
    throne.since = now
    throne.ball_color = color
    throne.return_node_id = came_from if came_from is not None else ship.voyage_origin_node_id
    add_notification(db, ship.owner_id, msg.conquister_entered(ship.name, CONQUISTER_NAME, color))
    announce(db, kicked_text or ann.conquister_entered(name, CONQUISTER_NAME))
