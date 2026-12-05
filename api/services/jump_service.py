"""Waypoint jumps (UO-style recall, sci-fi flavour).

A player saves Waypoints (saved nodes) and a ship can Jump to one, skipping hop-by-hop travel. The jump
costs energy proportional to the dijkstra path weight (so a far jump is expensive and impossible past the
battery), has a per-ship cooldown, and is NOT instant: it charges while the ship sits docked and
attackable, so an attack during the charge interrupts it (see attack_ship in ship_action_service).

Three virtual defaults are always offered and never stored: 'Home' (the player's capital), the first
game owner's capital (a shared hub) and TheConquister37 (the throne planet). All ship-state mutations go through lock_for_action.
"""
import time
from dataclasses import dataclass
from typing import Optional

from fastapi import HTTPException

from game.constants import JUMP_CHARGE_SECS, JUMP_COOLDOWN_SECS, WAYPOINTS_CAPACITY
from game.economy import ship_powered
from game.jump import jump_energy_cost
from models import Ship, Player, SpaceNode
from api.services.after_commit import publish_after_commit
from api.services.concurrency import lock_for_action
from repositories.notifications import add_notification
from api import notification_messages as msg
import repositories.waypoints as wp_repo


@dataclass
class WaypointDTO:
    id: int
    node_id: int
    created_at: int
    is_default: bool
    node_name: str = ""


@dataclass
class JumpDTO:
    jump_target_node_id: Optional[int]
    jump_ready_epoch_seconds: int
    energy_cost: int
    jump_cooldown_until: int


# ── helpers ─────────────────────────────────────────────────────────────────────────────────────────
def _node_name(db, node_id: int) -> str:
    node = db.get(SpaceNode, node_id)
    return (node.name or "") if node else ""


def _default_node_ids(db, player_id: int) -> set[int]:
    """The node ids reachable via the virtual default waypoints (player capital + owner capital)."""
    ids: set[int] = set()
    home = wp_repo.capital_node_id(db, player_id)
    if home is not None:
        ids.add(home)
    owner_cap = wp_repo.owner_capital_node_id(db)
    if owner_cap is not None:
        ids.add(owner_cap)
    conquister = _conquister_node_id(db)
    if conquister is not None:
        ids.add(conquister)
    return ids


def _conquister_node_id(db) -> Optional[int]:
    from api.services.conquister_planet_service import conquister_node_id
    return conquister_node_id(db)


def _publish_ship(db, ship: Ship) -> None:
    """Push the ship snapshot to the owner over SSE (so the client sees the charge/cooldown)."""
    if not ship.owner_id:
        return
    try:
        from api.services.tick_service import _ship_payload
        publish_after_commit(db, ship.owner_id, "ship", _ship_payload(db, ship))
    except Exception:
        pass


def _clear_jump(ship: Ship) -> None:
    """Clear a charging jump (leaves any cooldown untouched)."""
    ship.jump_target_node_id = None
    ship.jump_ready_epoch_seconds = 0


# ── waypoints ───────────────────────────────────────────────────────────────────────────────────────
def list_waypoints(db, player_id: int) -> list[WaypointDTO]:
    """The player's waypoints: the virtual defaults first (player capital + owner capital, deduped), then
    saved ones (excluding any that coincide with a default). Each is shown by its node's planet name."""
    out: list[WaypointDTO] = []
    seen: set[int] = set()

    home = wp_repo.capital_node_id(db, player_id)
    if home is not None:
        out.append(WaypointDTO(0, home, 0, True, _node_name(db, home)))
        seen.add(home)

    owner_cap = wp_repo.owner_capital_node_id(db)
    if owner_cap is not None and owner_cap not in seen:
        out.append(WaypointDTO(-1, owner_cap, 0, True, _node_name(db, owner_cap)))
        seen.add(owner_cap)

    conquister = _conquister_node_id(db)   # TheConquister37: a shared default for everyone
    if conquister is not None and conquister not in seen:
        out.append(WaypointDTO(-2, conquister, 0, True, _node_name(db, conquister)))
        seen.add(conquister)

    for wp in wp_repo.list_waypoints(db, player_id):
        if wp.node_id in seen:
            continue
        out.append(WaypointDTO(wp.id, wp.node_id, wp.created_at, False, _node_name(db, wp.node_id)))
        seen.add(wp.node_id)
    return out


def save_waypoint(db, ship: Ship) -> WaypointDTO:
    """Save the ship's current node as a waypoint for its owner. No-op (returns the default entry) when
    the current node is already a default capital."""
    ship = lock_for_action(db, ship)
    if ship is None:
        raise HTTPException(status_code=404, detail="Ship not found")
    if ship.arrival_epoch_seconds != 0 or ship.jump_ready_epoch_seconds:
        raise HTTPException(status_code=400, detail="Ship must be docked to save a waypoint")
    node_id = ship.current_node_id
    if node_id is None:
        raise HTTPException(status_code=400, detail="Ship has no current position")

    if node_id in _default_node_ids(db, ship.owner_id):
        return WaypointDTO(0, node_id, 0, True, _node_name(db, node_id))

    existing = wp_repo.get_waypoint_by_node(db, ship.owner_id, node_id)
    if existing is None and wp_repo.count_waypoints(db, ship.owner_id) >= WAYPOINTS_CAPACITY:
        raise HTTPException(status_code=400, detail=f"Waypoints full (max {WAYPOINTS_CAPACITY})")
    wp = wp_repo.save_waypoint(db, ship.owner_id, node_id)
    return WaypointDTO(wp.id, node_id, wp.created_at, False, _node_name(db, node_id))


def delete_waypoint(db, player_id: int, waypoint_id: int) -> None:
    if waypoint_id <= 0:
        raise HTTPException(status_code=400, detail="Cannot delete a default waypoint")
    if wp_repo.delete_waypoint(db, player_id, waypoint_id) == 0:
        raise HTTPException(status_code=404, detail="Waypoint not found")


# ── jump ────────────────────────────────────────────────────────────────────────────────────────────
def begin_jump(db, ship: Ship, node_id: int) -> JumpDTO:
    """Jump to one of the owner's waypoints (or a default capital). Validates the destination, cooldown
    and energy, then either completes at once (JUMP_CHARGE_SECS = 0) or sets the charge timer; energy
    is spent on completion (finalize_jump)."""
    ship = lock_for_action(db, ship)
    if ship is None:
        raise HTTPException(status_code=404, detail="Ship not found")
    now = int(time.time())
    if ship.arrival_epoch_seconds != 0:
        raise HTTPException(status_code=400, detail="Ship is traveling")
    if ship.jump_ready_epoch_seconds:
        raise HTTPException(status_code=400, detail="Ship is already charging a jump")
    if now < (ship.jump_cooldown_until or 0):
        raise HTTPException(status_code=400, detail=f"Jump on cooldown ({ship.jump_cooldown_until - now}s left)")
    if ship.current_node_id is None:
        raise HTTPException(status_code=400, detail="Ship has no current position")
    if node_id == ship.current_node_id:
        raise HTTPException(status_code=400, detail="Ship is already there")
    if db.get(SpaceNode, node_id) is None:
        raise HTTPException(status_code=404, detail="Destination not found")
    is_waypoint = node_id in _default_node_ids(db, ship.owner_id) \
        or wp_repo.get_waypoint_by_node(db, ship.owner_id, node_id) is not None
    if not is_waypoint:
        raise HTTPException(status_code=400, detail="Destination is not one of your waypoints")
    if not ship_powered(db, ship):
        raise HTTPException(status_code=400, detail="Insufficient energy to jump")

    cost = jump_energy_cost()
    if (ship.energy or 0) < cost:
        raise HTTPException(status_code=400, detail=f"Insufficient energy: this jump needs {cost}")

    ship.jump_target_node_id = node_id
    ship.jump_ready_epoch_seconds = now + JUMP_CHARGE_SECS
    if JUMP_CHARGE_SECS <= 0:
        # Instant jump: complete it now through the same path the tick uses (teleport, energy,
        # cooldown, TheConquister37 throne).
        finalize_jump(db, ship, now)
        _publish_ship(db, ship)
        return JumpDTO(None, 0, cost, ship.jump_cooldown_until or 0)
    if ship.owner_id:
        add_notification(db, ship.owner_id, msg.jump_charging(ship.name, _node_name(db, node_id) or "destination", JUMP_CHARGE_SECS))
    _publish_ship(db, ship)
    return JumpDTO(node_id, ship.jump_ready_epoch_seconds, cost, ship.jump_cooldown_until or 0)


def cancel_jump(db, ship: Ship) -> JumpDTO:
    ship = lock_for_action(db, ship)
    if ship is None:
        raise HTTPException(status_code=404, detail="Ship not found")
    if not ship.jump_ready_epoch_seconds:
        raise HTTPException(status_code=400, detail="No jump is charging")
    _clear_jump(ship)
    _publish_ship(db, ship)
    return JumpDTO(None, 0, 0, ship.jump_cooldown_until or 0)


def finalize_jump(db, ship: Ship, now: int) -> bool:
    """Complete a charged jump (called from the tick and the ship read-refresh). Teleports the ship to
    the target, spends energy, starts the cooldown. If no longer valid (destroyed, no route, or not
    enough energy) the jump is interrupted instead. Returns True if state changed.

    Assumes `ship` is already the locked row (callers go through lock_ship / lock_for_action)."""
    ready = ship.jump_ready_epoch_seconds or 0
    if not ready or now < ready:
        return False

    target_id = ship.jump_target_node_id
    owner = db.get(Player, ship.owner_id) if ship.owner_id else None
    dest = db.get(SpaceNode, target_id) if target_id else None

    cost = jump_energy_cost()
    valid = (
        dest is not None
        and (ship.hp or 0) > 1
        and ship.current_node_id is not None
        and (ship.energy or 0) >= cost
    )

    if not valid:
        _clear_jump(ship)
        if owner:
            add_notification(db, owner.id, msg.jump_interrupted(ship.name))
        return True

    origin_id = ship.current_node_id
    ship.current_node_id = target_id
    ship.destination_node_id = target_id
    ship.next_hop_node_id = None
    ship.arrival_epoch_seconds = 0
    ship.final_arrival_epoch_seconds = 0
    ship.initial_departure_epoch_seconds = 0
    ship.departure_epoch_seconds = 0
    ship.paused_epoch_seconds = 0
    ship.energy = max(0, (ship.energy or 0) - cost)
    ship.jump_cooldown_until = now + JUMP_COOLDOWN_SECS
    _clear_jump(ship)
    if owner:
        label = dest.name if dest.name else f"node #{dest.id}"
        add_notification(db, owner.id, msg.jump_complete(ship.name, label))
    # Jumping off TheConquister37 pays out its throne; landing on it takes the throne.
    from api.services.conquister_planet_service import on_ship_stopped, release_if_left
    release_if_left(db, now)
    on_ship_stopped(db, ship, now, came_from=origin_id)
    return True
