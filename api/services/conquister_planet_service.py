"""TheConquister37: the throne, ported from the former Telegram "king of the hill" game.

The throne is taken from the chats, as in the old game: a player whose game account is linked to a
Telegram user or an identified IRC nick (api/services/chat_link_service.py) writes the trigger phrase
"We @TheConquister37" in the Telegram group or the IRC channel (claim_from_chat). The new holder draws a
random ball colour (BALL_COLOR_WEIGHTS) and earns CONQUISTER_BALLS_PER_SECOND of it for as long as it
reigns, and its ship is brought onto the planet at once (a voyage or a charging jump is cancelled). The
previous holder is driven out, paid what it earned into its ship's hold (capped by free space: the rest
is lost) and, if its ship is still on the planet, sent back where it was before it took the throne.
Ships do not take the throne by stopping on the planet. Players under novice protection cannot take
it, and a protected holder is released the same way at startup (release_protected_holder).

Every entry and kick is announced publicly (Telegram + IRC) with the former bot's wording.

The planet itself stays in the galaxy as a sanctuary (no combat at the node) owned by a system player
(CONQUISTER_PLAYER_ID), so it can never be claimed, conquered or handed out at registration;
terraforming, species and the sanctuary toggle are refused on it (is_conquister_planet).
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
from game.protection import is_novice_protected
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
    release_protected_holder(db)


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


def _publish_ship(db, ship: Ship) -> None:
    try:
        from api.services.after_commit import publish_after_commit
        from api.services.tick_service import _ship_payload
        if ship.owner_id:
            publish_after_commit(db, ship.owner_id, "ship", _ship_payload(db, ship))
    except Exception:
        pass


def _player_ship(db, player_id: int) -> Optional[Ship]:
    """The ship a holder's earnings go to: the player's (first) ship, locked; None if it has none."""
    row = db.query(Ship.id).filter(Ship.owner_id == player_id).order_by(Ship.id.asc()).first()
    return lock_ship(db, row[0]) if row else None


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


def _place(ship: Ship, node_id: int) -> None:
    """Put the ship at rest on a node: any voyage, pause or charging jump is cancelled."""
    ship.current_node_id = node_id
    ship.destination_node_id = node_id
    ship.next_hop_node_id = None
    ship.arrival_epoch_seconds = ship.final_arrival_epoch_seconds = 0
    ship.departure_epoch_seconds = ship.initial_departure_epoch_seconds = 0
    ship.paused_epoch_seconds = 0
    ship.jump_target_node_id = None
    ship.jump_ready_epoch_seconds = 0


def _send_back(db, throne: ConquisterThrone, ship: Ship) -> Optional[str]:
    """A driven-out holder still on the planet goes back where it was before taking the throne (a
    neighbouring node if that is unknown or gone). Returns the name of where it went, or None if it
    had already left."""
    if ship.current_node_id != throne.node_id or (ship.arrival_epoch_seconds or 0) != 0:
        return None
    back = throne.return_node_id
    if back is None or back == throne.node_id or db.get(SpaceNode, back) is None:
        back = _neighbour(db, throne.node_id)
    if back is None:
        return None
    _place(ship, back)
    node = db.get(SpaceNode, back)
    return node.name or f"node #{node.id}"


def _evict(db, throne: ConquisterThrone, now: int):
    """Drive the current holder out: pay its earnings into its ship and send the ship back. Returns
    (old owner, old ship, earned, credited, colour, sent_to); the throne row is left for the caller."""
    old_owner = db.get(Player, throne.holder_player_id)
    old_ship = _player_ship(db, throne.holder_player_id)
    color = throne.ball_color or "gray"
    sent_to = None
    if old_ship is not None:
        earned, credited, color = _pay_out(db, throne, old_ship, now)
        sent_to = _send_back(db, throne, old_ship)
        _publish_ship(db, old_ship)
    else:   # no ship to take the balls: all is lost
        earned, credited = max(0, now - int(throne.since or now)) * CONQUISTER_BALLS_PER_SECOND, 0
    return old_owner, old_ship, earned, credited, color, sent_to


def release_protected_holder(db, now: Optional[int] = None) -> None:
    """A holder under novice protection may not reign: pay it, send it back and empty the throne.
    Protection never comes back once lost, so checking at startup is enough."""
    throne = _throne(db, lock=True)
    if throne is None or throne.holder_player_id is None:
        return
    holder = db.get(Player, throne.holder_player_id)
    if holder is None or not is_novice_protected(holder):
        return
    now = int(time.time()) if now is None else now
    old_owner, _ship, earned, credited, color, sent_to = _evict(db, throne, now)
    _clear(throne)
    add_notification(db, old_owner.id, msg.conquister_novice_released(
        CONQUISTER_NAME, credited, earned, color, sent_to))
    logger.info("%s released %s (novice protection): %d/%d balls, back at %s",
                CONQUISTER_NAME, old_owner.username, credited, earned, sent_to)
    db.flush()


def claim_from_chat(db, player: Player, now: Optional[int] = None) -> Optional[str]:
    """`player` wrote the trigger phrase in a chat: it takes the throne, driving out (and paying) the
    previous holder. Returns a short reply for the chat when nothing changed (already the holder), else
    None: the public announcement is the answer."""
    throne = _throne(db, lock=True)
    if throne is None:
        return None
    now = int(time.time()) if now is None else now
    if throne.holder_player_id == player.id:
        return ann.conquister_already_in(player.username, CONQUISTER_NAME)
    if is_novice_protected(player):
        return ann.conquister_novice_refused(player.username, CONQUISTER_NAME)

    kicked_text = None
    if throne.holder_player_id is not None:
        old_owner, _old_ship, earned, credited, color, sent_to = _evict(db, throne, now)
        if old_owner is not None:
            add_notification(db, old_owner.id, msg.conquister_kicked(
                CONQUISTER_NAME, player.username, credited, earned, color, sent_to))
            kicked_text = ann.conquister_kicked(player.username, old_owner.username, CONQUISTER_NAME,
                                                credited, _ball_label(db, color)[1])

    color = random.choices(BALL_COLORS, weights=BALL_COLOR_WEIGHTS, k=1)[0]
    ship = _player_ship(db, player.id)
    _clear(throne)
    throne.holder_ship_id = ship.id if ship is not None else None
    throne.holder_player_id = player.id
    throne.since = now
    throne.ball_color = color
    if ship is not None and throne.node_id is not None:
        # Brought onto the planet; remember where it was so a kick sends it back there.
        throne.return_node_id = ship.current_node_id if ship.current_node_id != throne.node_id else None
        _place(ship, throne.node_id)
        _publish_ship(db, ship)
    add_notification(db, player.id, msg.conquister_entered(CONQUISTER_NAME, color))
    announce(db, kicked_text or ann.conquister_entered(player.username, CONQUISTER_NAME))
    return None
