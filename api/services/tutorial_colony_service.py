"""Private tutorial colony provisioning."""
import time
from typing import Optional

from sqlalchemy import or_

from game.galaxy_generation import grow_colony_adjacent_to
from game.galaxy_layout import edge_weight, node_positions
from models import Event, NodeConnection, Planet, Player, SpaceNode
from api.services.after_commit import broadcast_after_commit
from api.services.onboarding_service import release_private_tutorial_colonies

# How many of the capital's lightest edges to consider when looking for a free graph-neighbor to
# reuse as the colony before minting a fresh adjacent one. The lightest neighbor is almost always
# free and lockable; capping keeps the scan bounded.
_COLONY_EDGE_CANDIDATES = 16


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


def _first_move_recorded(db, player_id: int) -> bool:
    return db.query(Event.id).filter(
        Event.player_id == player_id,
        Event.event_type == "first_move",
    ).first() is not None


def _ensure_tutorial_connection(db, capital: Planet, colony: Planet) -> None:
    """Connect capital and colony with the normal geometric edge weight, so the drawn arc length
    matches its weight like every other edge. The colony is chosen adjacent to the capital, so this
    edge usually already exists from galaxy generation (with the same geometric weight); this just
    guarantees it is present and normalized."""
    if capital.node_id == colony.node_id:
        return
    a, b = sorted((capital.node_id, colony.node_id))
    pos = node_positions([a, b])
    weight = edge_weight(pos[a], pos[b], a, b)
    connection = (
        db.query(NodeConnection)
        .filter(NodeConnection.node_a_id == a, NodeConnection.node_b_id == b)
        .with_for_update()
        .first()
    )
    if connection is None:
        db.add(NodeConnection(node_a_id=a, node_b_id=b, weight=weight))
    else:
        connection.weight = weight


def _reserve_tutorial_colony_planet(
    db,
    player: Player,
    capital: Planet,
    colony: Planet,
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
    _ensure_tutorial_connection(db, capital, colony)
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
    now: int,
) -> Optional[Planet]:
    """Reserve `colony` as a freshly registered player's private tutorial target.

    Registration creates the player and its capital in the same transaction, so the
    re-entrancy guards in ensure_tutorial_colony_planet (player FOR UPDATE, onboarding /
    first-move checks) cannot trip and are skipped here. Only the neutral, unclaimed
    reservation rules in _reserve_tutorial_colony_planet apply.
    """
    return _reserve_tutorial_colony_planet(db, player, capital, colony, now)


def _adjacent_free_colony(db, capital: Planet) -> Optional[Planet]:
    """A public unclaimed planet that is a graph-neighbor of the capital (a single short hop on the
    map), lightest edge first, so the drawn arc length matches its weight. Returns None when no
    free planet is directly adjacent — the caller then mints a guaranteed-adjacent fresh one rather
    than handing out a planet across the galaxy."""
    rows = (
        db.query(NodeConnection.node_a_id, NodeConnection.node_b_id)
        .filter(or_(
            NodeConnection.node_a_id == capital.node_id,
            NodeConnection.node_b_id == capital.node_id,
        ))
        .order_by(NodeConnection.weight.asc())
        .limit(_COLONY_EDGE_CANDIDATES)
        .all()
    )
    neighbor_ids = [b if a == capital.node_id else a for (a, b) in rows]
    for nid in neighbor_ids:
        planet = (
            db.query(Planet)
            .filter(
                Planet.node_id == nid,
                Planet.owner_id.is_(None),
                Planet.tutorial_owner_id.is_(None),
            )
            .with_for_update(skip_locked=True)
            .first()
        )
        if planet is not None:
            return planet
    return None


def ensure_tutorial_colony_planet(
    db,
    player: Player,
    *,
    capital: Planet = None,
    now: int = None,
    reserved_colony: Planet = None,
) -> Optional[Planet]:
    """Reserve a public planet adjacent to the capital as the private tutorial target, minting a
    fresh adjacent one when no free graph-neighbor exists, so the colony is always a single short
    hop from home on the map."""
    # Fast path: a player past onboarding never needs a tutorial colony, and this is called on every
    # map read (planets, connections, nodes) — taking a row lock there made those parallel requests
    # serialize on the same player row. The onboarding flags are monotonic (once set they stay set),
    # so the already-loaded player object is safe to trust here; skip the lock. The leftover-colony
    # cleanup is idempotent and a no-op once done, so it's safe without the lock too.
    if player.onboarding_completed_at is not None or player.onboarding_claim_complete:
        release_private_tutorial_colonies(db, player.id)
        return None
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

    now = now or int(time.time())
    if reserved_colony is not None:
        return _reserve_tutorial_colony_planet(db, locked_player, home, reserved_colony, now)

    colony = _adjacent_free_colony(db, home)
    if colony is None:
        colony = grow_colony_adjacent_to(db, home.node_id)
    return _reserve_tutorial_colony_planet(db, locked_player, home, colony, now)
