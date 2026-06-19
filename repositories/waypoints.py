"""Database primitives for player waypoints (saved jump destinations). Pure CRUD over the `waypoints`
table plus two capital lookups; the virtual 'Home'/owner-capital defaults are layered on in the service."""
import time

from models import Waypoint, Planet, Player


def list_waypoints(db, player_id: int) -> list[Waypoint]:
    """A player's saved waypoints, most recent first."""
    return (
        db.query(Waypoint)
        .filter(Waypoint.player_id == player_id)
        .order_by(Waypoint.created_at.desc())
        .all()
    )


def get_waypoint(db, player_id: int, waypoint_id: int) -> Waypoint | None:
    return (
        db.query(Waypoint)
        .filter(Waypoint.id == waypoint_id, Waypoint.player_id == player_id)
        .first()
    )


def get_waypoint_by_node(db, player_id: int, node_id: int) -> Waypoint | None:
    return (
        db.query(Waypoint)
        .filter(Waypoint.player_id == player_id, Waypoint.node_id == node_id)
        .first()
    )


def count_waypoints(db, player_id: int) -> int:
    return db.query(Waypoint).filter(Waypoint.player_id == player_id).count()


def save_waypoint(db, player_id: int, node_id: int, name: str) -> Waypoint:
    """Create (or rename, if it already exists) the player's waypoint for this node. Dedup is by the
    (player_id, node_id) unique constraint; capacity is enforced by the caller (service)."""
    existing = get_waypoint_by_node(db, player_id, node_id)
    if existing is not None:
        existing.name = name
        return existing
    wp = Waypoint(player_id=player_id, node_id=node_id, name=name, created_at=int(time.time()))
    db.add(wp)
    db.flush()   # assign wp.id within this transaction
    return wp


def delete_waypoint(db, player_id: int, waypoint_id: int) -> int:
    """Delete one of the player's saved waypoints. Returns rows deleted (0 if not theirs / not found)."""
    return (
        db.query(Waypoint)
        .filter(Waypoint.id == waypoint_id, Waypoint.player_id == player_id)
        .delete(synchronize_session=False)
    )


def capital_node_id(db, player_id: int) -> int | None:
    """The node id of the player's capital planet, or None if they have no capital."""
    return (
        db.query(Planet.node_id)
        .filter(Planet.owner_id == player_id, Planet.is_capital.is_(True))
        .order_by(Planet.id.asc())
        .limit(1)
        .scalar()
    )


def owner_capital_node_id(db) -> int | None:
    """The node id of the capital of the first game owner (Player.is_owner, lowest id) — the shared hub
    everyone gets a default waypoint to. None if there is no owner or the owner has no capital."""
    owner_id = (
        db.query(Player.id)
        .filter(Player.is_owner.is_(True))
        .order_by(Player.id.asc())
        .limit(1)
        .scalar()
    )
    if owner_id is None:
        return None
    return capital_node_id(db, owner_id)
