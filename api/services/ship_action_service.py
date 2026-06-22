"""Ship action service: move, attack-ship, upgrade, repair."""
import time
from dataclasses import dataclass, field
from typing import Optional

from fastapi import HTTPException

from game.combat import ShipCombatStats, resolve_ship_duel
from game.constants import (
    DEBUG_TRAVEL_SECS_PER_HOP,
    MAX_SHIP_LEVEL,
)
from game.economy import (
    OVERVOLTABLE_SLOTS,
    apply_ship_upgrade,
    effective_attack,
    effective_cloaking,
    effective_defense,
    effective_sensors,
    engine_speed,
    hop_travel_seconds,
    next_ship_upgrade_cost,
    ship_powered,
    ship_repair_cost,
    ship_upgrade_cost,
)
from game.graph import dijkstra_path, edge_weight
from models import Planet, Player, Ship, Item, SpaceNode
from api.services.after_commit import publish_after_commit
from api.services.concurrency import lock_for_action
from repositories.inventory import loot_ship_hold, pay_ship_balls
from repositories.events import record_event
from repositories.notifications import add_notification
from api.services.planet_service import map_node_ids, visible_node_ids
from repositories.ships import orbit_planet
from api.notification_messages import (
    ship_attack_report,
    ship_attacked_notice,
    ship_boarded_notice,
    jump_interrupted,
)
from api.announcement_messages import ship_boarded, ship_defeated
from api.services.telegram_announce_service import announce
from api.services.combat_helpers import (
    forfeit_protection,
    require_not_sanctuary,
    require_ready_to_fight,
    require_target_attackable,
)
from api.services.npc_player_service import npc_player_of_owner
from api.services.relationship_service import apply_relationship_penalty


@dataclass
class MoveResult:
    destination_node_id: int
    next_hop_node_id: int
    hops: int
    total_weight: int
    eta_seconds: int
    total_eta_seconds: int
    departure_epoch_seconds: int
    arrival_epoch_seconds: int
    final_arrival_epoch_seconds: int
    current_node_id: int = 0
    path: list = field(default_factory=list)


@dataclass
class AttackShipResult:
    winner_id: int
    loser_id: int
    fight_rounds: int
    dmg_to_target: int
    dmg_to_attacker: int
    attacker_wins: bool
    ambush: bool = False
    opening_side: str = "attacker"
    opening_damage: int = 0
    attacker_crits: int = 0
    boarded: bool = False
    board_attacker_wins: bool = False
    board_fight_rounds: int = 0
    board_survivors: int = 0
    board_surviving_garrison: int = 0
    loot: list = field(default_factory=list)
    # When the defeated defender was guarding a conquerable enemy planet at the shared node, the
    # client offers a "go to planet" shortcut to finish the conquest (None otherwise).
    target_planet_id: Optional[int] = None
    target_planet_name: Optional[str] = None
    target_planet_node_id: Optional[int] = None


@dataclass
class ShipUpgradeResult:
    level: int
    hull: int
    hold: int
    hp: int
    cost: int
    next_cost: Optional[int]


@dataclass
class ShipRepairResult:
    hp: int
    hull: int
    cost: int



@dataclass
class UseItemResult:
    message: str
    kind: str = "message"          # "message" (plain notice) | "terminal" (open the chat view)
    session_token: Optional[str] = None
    terminal_name: Optional[str] = None


@dataclass
class DestroyItemResult:
    item_id: int
    item_name: str
    quantity_destroyed: int
    quantity_remaining: int


@dataclass
class RecallResult:
    current_node_id: int
    next_hop_node_id: Optional[int]
    destination_node_id: Optional[int]
    departure_epoch_seconds: int
    arrival_epoch_seconds: int
    final_arrival_epoch_seconds: int


def _own_planet_in_orbit(db, ship: Ship) -> Planet:
    """Return the planet the ship orbits, requiring it to be owned by the ship's owner."""
    if ship.arrival_epoch_seconds != 0:
        raise HTTPException(status_code=400, detail="Cannot act while traveling")
    planet = orbit_planet(db, ship)
    if planet is None or planet.owner_id != ship.owner_id:
        raise HTTPException(status_code=400, detail="Ship must orbit one of its owner's planets")
    return planet


def _path_eta_seconds(db, path, speed: int) -> int:
    """Total travel seconds along a node path at the given engine speed (>= 1s per hop)."""
    return sum(
        hop_travel_seconds(edge_weight(db, path[i], path[i + 1]) or 1, speed)
        for i in range(len(path) - 1)
    )


def _reverse_current_hop(db, ship: Ship, now: int, final_destination_id: int = None) -> MoveResult:
    """Turn the ship around mid-hop, sending it back to its departure node.

    Sets departure_epoch_seconds to a past value so the frontend animation
    lerp(next_hop→current) places the ship at the correct visual position at `now`.
    If final_destination_id differs from the hop origin, the ship will continue
    from the origin toward final_destination_id once it arrives there.
    Returns the authoritative server path so the frontend needs no Dijkstra.
    """
    hop_duration = max(1, ship.arrival_epoch_seconds - ship.departure_epoch_seconds)
    elapsed = now - ship.departure_epoch_seconds
    f = max(0.0, min(1.0, elapsed / hop_duration))

    origin_id = ship.current_node_id
    midpoint_id = ship.next_hop_node_id
    final_dest_id = final_destination_id if final_destination_id is not None else origin_id
    speed = max(1, engine_speed(db, ship))

    if f < 0.01:
        ship.arrival_epoch_seconds = 0
        ship.final_arrival_epoch_seconds = 0
        ship.initial_departure_epoch_seconds = 0
        ship.next_hop_node_id = None
        ship.destination_node_id = final_dest_id
        if final_dest_id == origin_id:
            server_path = [origin_id]
            onward_eta = 0
        else:
            server_path = dijkstra_path(db, origin_id, final_dest_id) or [origin_id]
            onward_eta = _path_eta_seconds(db, server_path, speed)
        # The ship is effectively still at the origin; the tick starts the onward journey, but
        # report the real ETA to the final destination so the message isn't misleading.
        return MoveResult(final_dest_id, origin_id, 0, 0, 0, onward_eta, ship.departure_epoch_seconds, 0, 0,
                          current_node_id=origin_id, path=server_path)

    # Returning to the origin re-covers the same fraction f of the hop at the same
    # speed, so the return is a full hop (duration == hop_duration) with the ship
    # already (1 - f) of the way along it. Remaining time is f * hop_duration.
    # (Using f * return_duration here shrank the trip by f each reversal, letting
    # players collapse travel time by oscillating between the two nodes.)
    remaining = max(1, int(f * hop_duration))
    new_departure = now - int((1.0 - f) * hop_duration)
    new_arrival = now + remaining

    ship.current_node_id = midpoint_id
    ship.next_hop_node_id = origin_id
    ship.destination_node_id = final_dest_id
    ship.departure_epoch_seconds = new_departure
    ship.arrival_epoch_seconds = new_arrival

    if final_dest_id == origin_id:
        server_path = [midpoint_id, origin_id]
        onward_eta = 0
    else:
        rest = dijkstra_path(db, origin_id, final_dest_id) or [origin_id]
        server_path = [midpoint_id] + rest
        onward_eta = _path_eta_seconds(db, rest, speed)

    # final_arrival reflects the WHOLE trip: reverse back to origin (remaining) plus the onward
    # route to the destination, so the reported ETA isn't just the turn-around time.
    ship.final_arrival_epoch_seconds = new_arrival + onward_eta

    return MoveResult(
        destination_node_id=final_dest_id,
        next_hop_node_id=origin_id,
        hops=1,
        total_weight=0,
        eta_seconds=remaining,
        total_eta_seconds=remaining + onward_eta,
        departure_epoch_seconds=new_departure,
        arrival_epoch_seconds=new_arrival,
        final_arrival_epoch_seconds=new_arrival + onward_eta,
        current_node_id=midpoint_id,
        path=server_path,
    )


def _continue_current_hop(db, ship: Ship, now: int, final_dest_id: int,
                          path_from_midpoint, onward_eta: int) -> MoveResult:
    """Redirect mid-hop by finishing the current arc to next_hop, then routing onward to
    final_dest_id. The in-progress arc (departure/arrival/current_node) is left untouched — the
    ship keeps its exact position and heading — so only the destination and whole-trip ETA change;
    the tick reroutes from next_hop on arrival. Forward-exit twin of _reverse_current_hop."""
    origin_id = ship.current_node_id
    midpoint_id = ship.next_hop_node_id
    remaining_to_mid = max(0, ship.arrival_epoch_seconds - now)

    ship.destination_node_id = final_dest_id
    ship.final_arrival_epoch_seconds = ship.arrival_epoch_seconds + onward_eta

    # Path[0] is the node the ship animates FROM (origin), then the onward route from the midpoint.
    server_path = [origin_id] + (path_from_midpoint or [midpoint_id])
    total_weight = sum(
        edge_weight(db, server_path[i], server_path[i + 1]) or 1
        for i in range(len(server_path) - 1)
    )
    return MoveResult(
        destination_node_id=final_dest_id,
        next_hop_node_id=midpoint_id,
        hops=len(server_path) - 1,
        total_weight=total_weight,
        eta_seconds=remaining_to_mid,
        total_eta_seconds=remaining_to_mid + onward_eta,
        departure_epoch_seconds=ship.departure_epoch_seconds,
        arrival_epoch_seconds=ship.arrival_epoch_seconds,
        final_arrival_epoch_seconds=ship.final_arrival_epoch_seconds,
        current_node_id=origin_id,
        path=server_path,
    )


@dataclass
class _MidflightPlan:
    """How a mid-arc ship will reach a destination: continue to next_hop, or reverse to
    current_node. `preview_path` is the route as drawn, anchored at the ship's current node, so the
    map preview can match exactly where the ship will go."""
    mode: str                                  # 'continue' | 'reverse'
    preview_path: list
    path_from_midpoint: Optional[list] = None  # set only for 'continue', fed to _continue_current_hop
    eta_from_midpoint: Optional[int] = None


def _midflight_route_plan(db, ship: Ship, destination_id: int, speed: int, now: int) -> Optional[_MidflightPlan]:
    """Decide, without mutating the ship, how a ship mid-arc reaches destination_id: continue to
    the node ahead (next_hop) or reverse to the node behind (current_node) — whichever is sooner
    (ties go forward). Single source of truth shared by move_ship (which executes it) and the
    /path preview (which draws it), so the previewed line can't diverge from the real move.
    Returns None when the destination is unreachable from both ends."""
    origin = ship.current_node_id            # node behind the ship
    midpoint = ship.next_hop_node_id         # node ahead, the one it is heading to
    hop_duration = max(1, ship.arrival_epoch_seconds - ship.departure_epoch_seconds)
    f = max(0.0, min(1.0, (now - ship.departure_epoch_seconds) / hop_duration))
    time_to_midpoint = (1.0 - f) * hop_duration   # remaining time to the node ahead
    time_to_origin = f * hop_duration              # time to turn around to the node behind

    path_from_midpoint = ([midpoint] if destination_id == midpoint
                          else dijkstra_path(db, midpoint, destination_id))
    path_from_origin = ([origin] if destination_id == origin
                        else dijkstra_path(db, origin, destination_id))

    eta_from_midpoint = _path_eta_seconds(db, path_from_midpoint, speed) if path_from_midpoint is not None else None
    eta_from_origin = _path_eta_seconds(db, path_from_origin, speed) if path_from_origin is not None else None
    forward_total = time_to_midpoint + eta_from_midpoint if eta_from_midpoint is not None else None
    reverse_total = time_to_origin + eta_from_origin if eta_from_origin is not None else None

    if forward_total is None and reverse_total is None:
        return None
    if forward_total is not None and (reverse_total is None or forward_total <= reverse_total):
        # Continue: the drawn route is current_node -> next_hop -> ... -> destination.
        return _MidflightPlan("continue", [origin] + path_from_midpoint, path_from_midpoint, eta_from_midpoint)
    # Reverse: the ship returns to current_node and routes onward from there; the preview is that
    # route, anchored at current_node.
    return _MidflightPlan("reverse", path_from_origin)


def preview_route(db, ship: Ship, destination_id: int) -> list:
    """The route the ship will actually follow to destination_id, as drawn (anchored at its current
    node). For a mid-arc ship this runs the same continue-vs-reverse decision as move_ship, so the
    previewed line matches the real move; otherwise it is a plain shortest path. Returns []."""
    if not ship.current_node_id:
        return []
    if ship.arrival_epoch_seconds and ship.next_hop_node_id and ship.next_hop_node_id != ship.current_node_id:
        speed = max(1, engine_speed(db, ship))
        plan = _midflight_route_plan(db, ship, destination_id, speed, int(time.time()))
        return plan.preview_path if plan else []
    return dijkstra_path(db, ship.current_node_id, destination_id) or []


def move_ship(db, ship: Ship, destination_node_id: int, debug: bool = False) -> MoveResult:
    ship = lock_for_action(db, ship)
    if ship is None:
        raise HTTPException(status_code=404, detail="Ship not found")
    if ship.jump_ready_epoch_seconds:
        raise HTTPException(status_code=400, detail="Ship is charging a jump — cancel it first")
    dest_node = db.get(SpaceNode, destination_node_id)
    if dest_node is None:
        raise HTTPException(status_code=404, detail="Destination node not found")
    visible_ids = visible_node_ids(db, ship.owner_id)
    if destination_node_id not in visible_ids:
        raise HTTPException(status_code=404, detail="Destination node not found")

    speed = engine_speed(db, ship)
    if speed == 0:
        raise HTTPException(status_code=400, detail="Ship has no engine")

    # The engine needs power to run: an unpowered ship cannot start or redirect travel.
    # (lock_for_action already refreshed energy and finalized any pending arrival.)
    if not debug and not ship_powered(db, ship):
        raise HTTPException(status_code=400, detail="Insufficient energy to travel")

    current_node_id = ship.current_node_id
    if current_node_id is None:
        raise HTTPException(status_code=400, detail="Ship has no current position")

    now = int(time.time())

    # Mid-flight: the ship is visually between current_node (the node behind) and next_hop (ahead)
    # and can only leave the arc at one of those two ends. Cost out both exits — continue forward to
    # next_hop, or reverse back to current_node — and take whichever reaches the destination sooner.
    # Ties go forward, to avoid a pointless backtrack. Either way the ship never teleports.
    if ship.arrival_epoch_seconds != 0 and ship.next_hop_node_id is not None:
        plan = _midflight_route_plan(db, ship, destination_node_id, speed, now)
        if plan is None:
            raise HTTPException(status_code=422, detail="No path exists to the destination node")
        if plan.mode == "continue":
            return _continue_current_hop(db, ship, now, destination_node_id,
                                         plan.path_from_midpoint, plan.eta_from_midpoint)
        return _reverse_current_hop(db, ship, now, final_destination_id=destination_node_id)

    # Not traveling: cancel if already at destination.
    if current_node_id == destination_node_id:
        ship.arrival_epoch_seconds = 0
        ship.destination_node_id = destination_node_id
        ship.next_hop_node_id = None
        ship.departure_epoch_seconds = 0
        ship.final_arrival_epoch_seconds = 0
        ship.initial_departure_epoch_seconds = 0
        return MoveResult(destination_node_id, destination_node_id, 0, 0, 0, 0, 0, 0, 0,
                          current_node_id=current_node_id, path=[current_node_id])

    path = dijkstra_path(db, current_node_id, destination_node_id)
    if path is None:
        raise HTTPException(status_code=422, detail="No path exists to the destination node")
    # The route may legitimately pass through nodes shown on the map but not interactable
    # (e.g. other players' reserved colonies), so check against the map's node set, not the
    # narrower planet-visibility set.
    routable_ids = map_node_ids(db, ship.owner_id)
    if any(node_id not in routable_ids for node_id in path):
        raise HTTPException(status_code=422, detail="No visible path exists to the destination node")

    next_hop_id = path[1]
    hop_weight = edge_weight(db, current_node_id, next_hop_id) or 1
    eta_sec = DEBUG_TRAVEL_SECS_PER_HOP if debug else hop_travel_seconds(hop_weight, speed)

    hops = len(path) - 1
    total_weight = sum(
        edge_weight(db, path[i], path[i + 1]) or 1
        for i in range(hops)
    )
    total_eta_sec = DEBUG_TRAVEL_SECS_PER_HOP * hops if debug else _path_eta_seconds(db, path, speed)

    ship.destination_node_id = destination_node_id
    ship.next_hop_node_id = next_hop_id
    ship.departure_epoch_seconds = now
    ship.arrival_epoch_seconds = now + eta_sec
    ship.final_arrival_epoch_seconds = now + total_eta_sec
    ship.initial_departure_epoch_seconds = now

    record_event(db, ship.owner_id, "first_move")

    return MoveResult(
        destination_node_id,
        next_hop_id,
        hops,
        total_weight,
        eta_sec,
        total_eta_sec,
        now,
        ship.arrival_epoch_seconds,
        ship.final_arrival_epoch_seconds,
        current_node_id=current_node_id,
        path=path,
    )


def _require_target_ship(db, ship: Ship, target_ship_id: int, verb: str) -> Ship:
    target = db.get(Ship, target_ship_id)
    if target is None:
        raise HTTPException(status_code=404, detail="Target ship not found")
    if target.owner_id == ship.owner_id:
        raise HTTPException(status_code=400, detail=f"Cannot {verb} own ship")
    if target.current_node_id != ship.current_node_id:
        raise HTTPException(status_code=400, detail="Target ship is not at the same position")
    if target.arrival_epoch_seconds != 0:
        raise HTTPException(status_code=400, detail="Target ship is traveling")
    return target


def _execute_boarding(db, ship: Ship, target: Ship) -> list:
    """Loot a disabled target ship. Returns loot list."""
    loot = [
        {"item_name": item.name, "quantity": quantity}
        for item, _, quantity in loot_ship_hold(db, ship, target)
    ]
    attacker_owner = db.get(Player, ship.owner_id)
    if target.owner_id is not None:
        attacker_name = attacker_owner.username if attacker_owner else "an enemy"
        add_notification(
            db, target.owner_id, ship_boarded_notice(target.name, attacker_name, True)
        )
        target_owner = db.get(Player, target.owner_id)
        announce(
            db,
            ship_boarded(
                attacker_name,
                target_owner.username if target_owner else "a player",
                target.name,
            ),
        )
    return loot


def _conquerable_defended_planet(db, ship: Ship, target: Ship):
    """After a duel leaves the target disabled, the planet it was guarding at the shared node may now
    be ripe for conquest. Return (id, name, node_id) when there is an enemy-owned, conquerable planet
    (not a capital) at the target's position, so the client can offer a "go to planet" shortcut to
    finish the conquest; else (None, None, None)."""
    if target.hp > 1 or target.owner_id is None or target.owner_id == ship.owner_id:
        return None, None, None
    planet = db.query(Planet).filter(Planet.node_id == target.current_node_id).first()
    if planet is None or planet.owner_id != target.owner_id or planet.is_capital or planet.is_sanctuary:
        return None, None, None
    return planet.id, planet.node.name, planet.node_id


def _destroy_npc_defender(db, target: Ship) -> None:
    """Destroy a defeated NPC defender and stamp its planet's respawn clock, so the tick re-seeds a
    fresh one after the NPC's respawn window. NPC ships have no 1-HP survival floor, so the ship is
    removed rather than left as a derelict."""
    planet = db.query(Planet).filter(Planet.node_id == target.current_node_id).first()
    if planet is not None:
        planet.doronzo_defender_died_at = int(time.time())
    db.delete(target)


def attack_ship(db, ship: Ship, target_ship_id: int, att_stance: str = "defensive") -> AttackShipResult:
    target = db.get(Ship, target_ship_id)
    if target is None:
        raise HTTPException(status_code=404, detail="Target ship not found")
    # Lock both combatants (deadlock-safe order) and materialize their energy/arrival, so the
    # duel reads the real powered state — the target especially, a passive third party whose
    # snapshot is otherwise stale until its next tick or read.
    ship, target = lock_for_action(db, ship, target)
    if ship is None:
        raise HTTPException(status_code=404, detail="Ship not found")
    require_ready_to_fight(ship, "attack")
    if effective_attack(db, ship) == 0:
        raise HTTPException(status_code=400, detail="Ship has no weapon")
    target = _require_target_ship(db, ship, target_ship_id, "attack")
    require_not_sanctuary(db, ship.current_node_id, "attack")   # same-node enforced above → covers both ships
    require_target_attackable(db, target.owner_id, "attacked")
    forfeit_protection(db, ship.owner_id)
    # A waypoint jump charges while the ship sits docked and vulnerable: being attacked interrupts it.
    if target.jump_ready_epoch_seconds:
        target.jump_target_node_id = None
        target.jump_ready_epoch_seconds = 0
        if target.owner_id:
            add_notification(db, target.owner_id, jump_interrupted(target.name))
    # Attacking an NPC-owned ship is a hostile act: lower the attacker's standing with that NPC by
    # one step (any outcome — win, loss, or finishing off a disabled defender).
    target_npc = npc_player_of_owner(db, target.owner_id)
    if target_npc is not None:
        apply_relationship_penalty(db, ship.owner_id, target_npc)

    # Already disabled — skip the duel. A real player's ship is boarded and looted; a Doronzo NPC
    # ship has no 1-HP survival floor, so it is destroyed instead (its hold is empty, nothing to loot).
    if target.hp <= 1:
        cp_id, cp_name, cp_node = _conquerable_defended_planet(db, ship, target)
        loot = []
        destroyed = npc_player_of_owner(db, target.owner_id) is not None
        if destroyed:
            _destroy_npc_defender(db, target)
        else:
            loot = _execute_boarding(db, ship, target)
        try:
            from api.services.tick_service import _ship_payload

            publish_after_commit(db, ship.owner_id, "ship", _ship_payload(db, ship))
            if target.owner_id is not None and not destroyed:
                publish_after_commit(db, target.owner_id, "ship", _ship_payload(db, target))
        except Exception:
            pass
        return AttackShipResult(
            winner_id=ship.id,
            loser_id=target.id,
            fight_rounds=0,
            dmg_to_target=0,
            dmg_to_attacker=0,
            attacker_wins=True,
            boarded=not destroyed,
            board_attacker_wins=not destroyed,
            board_fight_rounds=0,
            board_survivors=0,
            board_surviving_garrison=0,
            loot=loot,
            target_planet_id=cp_id,
            target_planet_name=cp_name,
            target_planet_node_id=cp_node,
        )

    att_stats = ShipCombatStats(
        atk=effective_attack(db, ship),
        defense=effective_defense(db, ship),
        sensors=effective_sensors(db, ship),
        speed=engine_speed(db, ship),
        cloak=effective_cloaking(db, ship),
        stance=att_stance,
    )
    def_stats = ShipCombatStats(
        atk=effective_attack(db, target),
        defense=effective_defense(db, target),
        sensors=effective_sensors(db, target),
        speed=engine_speed(db, target),
        cloak=effective_cloaking(db, target),
        stance=getattr(target, "stance", "defensive") or "defensive",
    )
    result = resolve_ship_duel(ship, target, att_stats, def_stats)
    attacker_wins = result.winner.id == ship.id

    add_notification(
        db,
        ship.owner_id,
        ship_attack_report(
            target.name,
            attacker_wins,
            result.fight_rounds,
            result.dmg_to_target,
            result.dmg_to_attacker,
            ship.hp,
            ship.hull,
            target.hp,
            target.hull,
            att_stance,
            ambush=result.ambush,
            opening_side=result.opening_side,
            opening_damage=result.opening_damage,
            crits=result.attacker_crits,
        ),
        push=False,
        toast=False,
    )
    if target.owner_id is not None:
        add_notification(
            db, target.owner_id, ship_attacked_notice(target.name, ship.name, attacker_wins)
        )

    # Announce only decisive duels (the loser left disabled), not every exchange of fire.
    if result.loser.hp <= 1:
        winner_owner = db.get(Player, result.winner.owner_id) if result.winner.owner_id else None
        loser_owner = db.get(Player, result.loser.owner_id) if result.loser.owner_id else None
        announce(
            db,
            ship_defeated(
                winner_owner.username if winner_owner else "A player",
                result.winner.name,
                loser_owner.username if loser_owner else "a player",
                result.loser.name,
            ),
        )

    cp_id, cp_name, cp_node = _conquerable_defended_planet(db, ship, target)
    boarded = False
    destroyed = False
    loot = []
    if target.hp <= 1 and npc_player_of_owner(db, target.owner_id) is not None:
        # NPC ships have no 1-HP survival floor like real players: once a duel leaves the defender
        # disabled it is destroyed (and its planet's respawn clock is stamped), not left as a 1-HP
        # derelict that no longer defends but would still block re-seeding.
        _destroy_npc_defender(db, target)
        destroyed = True
    elif attacker_wins and target.hp <= 1:
        loot = _execute_boarding(db, ship, target)
        boarded = True

    try:
        from api.services.tick_service import _ship_payload

        publish_after_commit(db, ship.owner_id, "ship", _ship_payload(db, ship))
        if target.owner_id is not None and not destroyed:
            publish_after_commit(db, target.owner_id, "ship", _ship_payload(db, target))
    except Exception:
        pass
    record_event(db, ship.owner_id, "first_combat")

    return AttackShipResult(
        winner_id=result.winner.id,
        loser_id=result.loser.id,
        fight_rounds=result.fight_rounds,
        dmg_to_target=result.dmg_to_target,
        dmg_to_attacker=result.dmg_to_attacker,
        attacker_wins=attacker_wins,
        ambush=result.ambush,
        opening_side=result.opening_side,
        opening_damage=result.opening_damage,
        attacker_crits=result.attacker_crits,
        boarded=boarded,
        board_attacker_wins=boarded,
        board_fight_rounds=0,
        board_survivors=0,
        board_surviving_garrison=0,
        loot=loot,
        target_planet_id=cp_id,
        target_planet_name=cp_name,
        target_planet_node_id=cp_node,
    )


def upgrade_ship(db, ship: Ship, debug: bool = False) -> ShipUpgradeResult:
    """Raise the ship one level, paying from the ship hold."""
    ship = lock_for_action(db, ship)
    if ship is None:
        raise HTTPException(status_code=404, detail="Ship not found")
    if ship.level >= MAX_SHIP_LEVEL:
        raise HTTPException(status_code=400, detail=f"Ship already at max level {MAX_SHIP_LEVEL}")

    cost = ship_upgrade_cost(ship.level)
    if not debug and not pay_ship_balls(db, ship, cost):
        raise HTTPException(status_code=400, detail=f"Not enough balls in hold (need {cost})")

    apply_ship_upgrade(ship)
    if ship.owner_id:
        try:
            from api.services.tick_service import _ship_payload

            publish_after_commit(db, ship.owner_id, "ship", _ship_payload(db, ship))
        except Exception:
            pass
    next_cost = next_ship_upgrade_cost(ship.level)
    return ShipUpgradeResult(
        level=ship.level,
        hull=ship.hull,
        hold=ship.hold,
        hp=ship.hp,
        cost=cost,
        next_cost=next_cost,
    )


def repair_ship(db, ship: Ship, debug: bool = False) -> ShipRepairResult:
    """Restore the ship to full HP, paying from the ship hold.

    Repairs are allowed anywhere; away from one of your own colonies they cost
    SHIP_REPAIR_AWAY_MULTIPLIER× as much.
    """
    ship = lock_for_action(db, ship)
    if ship is None:
        raise HTTPException(status_code=404, detail="Ship not found")
    if ship.hp >= ship.hull:
        raise HTTPException(status_code=400, detail="Ship is already at full HP")

    planet = orbit_planet(db, ship)
    at_colony = planet is not None and planet.owner_id == ship.owner_id
    cost = ship_repair_cost(ship.hull, ship.hp, at_colony)
    if not debug and not pay_ship_balls(db, ship, cost):
        raise HTTPException(status_code=400, detail=f"Not enough balls in hold (need {cost})")

    ship.hp = ship.hull
    if ship.owner_id:
        try:
            from api.services.tick_service import _ship_payload

            publish_after_commit(db, ship.owner_id, "ship", _ship_payload(db, ship))
        except Exception:
            pass
    return ShipRepairResult(hp=ship.hp, hull=ship.hull, cost=cost)


def use_item(db, ship: Ship, item_id: int) -> UseItemResult:
    ship = lock_for_action(db, ship)
    if ship is None:
        raise HTTPException(status_code=404, detail="Ship not found")
    from models import ItemCatalog as ItemModel
    item = db.get(ItemModel, item_id)
    if item is None:
        raise HTTPException(status_code=404, detail="Item not found")
    if not item.usable:
        raise HTTPException(status_code=400, detail="Item is not usable")
    si = db.query(Item).filter(Item.ship_id == ship.id, Item.catalog_id == item_id).first()
    if si is None or si.quantity <= 0:
        raise HTTPException(status_code=400, detail="Item not in ship hold")
    from repositories.terminals import get_terminal_by_catalog, get_or_create_session
    terminal = get_terminal_by_catalog(db, item_id)
    if terminal is not None:
        session = get_or_create_session(db, terminal.id, ship.owner_id)
        return UseItemResult(
            message=f"Connecting to {item.name}…",
            kind="terminal",
            session_token=session.session_token,
            terminal_name=item.name,
        )
    add_notification(db, ship.owner_id, "Hello, world!", push=False)
    return UseItemResult(message="Hello, world!")


def destroy_item(db, ship: Ship, instance_id: int, quantity: int) -> DestroyItemResult:
    """Permanently remove up to `quantity` units of a hold item (identified by its Item
    instance id) from the ship. Locks the ship through the lock_for_action chokepoint so the
    destruction is serialized with other actions; the row must live in this ship's hold."""
    ship = lock_for_action(db, ship)
    if ship is None:
        raise HTTPException(status_code=404, detail="Ship not found")
    if quantity <= 0:
        raise HTTPException(status_code=400, detail="quantity must be positive")
    row = (
        db.query(Item)
        .filter(Item.id == instance_id, Item.ship_id == ship.id)
        .with_for_update()
        .one_or_none()
    )
    if row is None:
        raise HTTPException(status_code=400, detail="Item not in ship hold")
    from models import ItemCatalog as ItemModel
    cat = db.get(ItemModel, row.catalog_id)
    catalog_id = row.catalog_id
    item_name = cat.name if cat else "Item"
    destroyed = min(quantity, row.quantity or 0)
    row.quantity = (row.quantity or 0) - destroyed
    remaining = row.quantity
    if row.quantity <= 0:
        db.delete(row)
        remaining = 0
    db.flush()
    try:
        from api.services.tick_service import _ship_payload
        publish_after_commit(db, ship.owner_id, "ship", _ship_payload(db, ship))
    except Exception:
        pass
    return DestroyItemResult(
        item_id=catalog_id,
        item_name=item_name,
        quantity_destroyed=destroyed,
        quantity_remaining=remaining,
    )


def set_module_overvolt(db, ship: Ship, slot: str, on: bool) -> dict:
    """Toggle a module's live overvolt on or off. Materializes energy first (lock_for_action) so
    the drain accrued under the previous setting is banked before the rate changes, then flips the
    flag. Returns the refreshed ship payload (energy stats reflect the new load); the brownout in
    the tick will disengage it again if the battery cannot sustain it."""
    if slot not in OVERVOLTABLE_SLOTS:
        raise HTTPException(status_code=400, detail=f"slot must be one of {sorted(OVERVOLTABLE_SLOTS)}")
    ship = lock_for_action(db, ship)
    if ship is None:
        raise HTTPException(status_code=404, detail="Ship not found")
    if getattr(ship, f"{slot}_id") is None:
        raise HTTPException(status_code=400, detail=f"Ship has no {slot} module")
    setattr(ship, f"overvolt_{slot}", bool(on))
    # Overvolting the engine changes travel speed: re-time the hop already in progress so the
    # ship speeds up (or slows down) immediately, not only from the next node.
    if slot == "engine":
        from game.ticks import reschedule_current_hop
        reschedule_current_hop(db, ship, int(time.time()))
    db.flush()
    from api.services.tick_service import _ship_payload
    payload = _ship_payload(db, ship)
    if ship.owner_id:
        try:
            publish_after_commit(db, ship.owner_id, "ship", payload)
        except Exception:
            pass
    return payload


def recall_ship(db, ship: Ship) -> RecallResult:
    """Reverse a traveling ship's current hop, sending it back toward its departure node."""
    ship = lock_for_action(db, ship)
    if ship is None:
        raise HTTPException(status_code=404, detail="Ship not found")
    if ship.arrival_epoch_seconds == 0:
        raise HTTPException(status_code=400, detail="Ship is not traveling")
    if ship.next_hop_node_id is None or ship.next_hop_node_id == ship.current_node_id:
        ship.arrival_epoch_seconds = 0
        ship.final_arrival_epoch_seconds = 0
        ship.initial_departure_epoch_seconds = 0
        ship.next_hop_node_id = None
        ship.destination_node_id = ship.current_node_id
        return RecallResult(
            current_node_id=ship.current_node_id,
            next_hop_node_id=None,
            destination_node_id=ship.current_node_id,
            departure_epoch_seconds=0,
            arrival_epoch_seconds=0,
            final_arrival_epoch_seconds=0,
        )
    now = int(time.time())
    _reverse_current_hop(db, ship, now, final_destination_id=ship.current_node_id)
    return RecallResult(
        current_node_id=ship.current_node_id,
        next_hop_node_id=ship.next_hop_node_id,
        destination_node_id=ship.destination_node_id,
        departure_epoch_seconds=ship.departure_epoch_seconds,
        arrival_epoch_seconds=ship.arrival_epoch_seconds,
        final_arrival_epoch_seconds=ship.final_arrival_epoch_seconds,
    )


