"""Hourly Doronzo Empire offensive: the NPC raids and conquers player worlds.

Driven by the background tick (api/services/tick_service.py) once every
DORONZO_OFFENSIVE_INTERVAL_SECONDS. Each run, up to one idle Doronzo defender per real player sets
out to raid the *nearest* eligible player-occupied planet from where it sits: instead of teleporting,
each ship
travels to its target like any player ship (start_travel), and the garrison fight + conquest happen
when it arrives (resolve_doronzo_arrival, from finalize_ship_arrival). Winning transfers the planet
to the Doronzo Empire and the raider stays in orbit as its new garrison; losing leaves the raider
disabled in orbit for the player to finish off. Capitals, tutorial colonies, and novice-protected
players are off limits, and two raiders never target the same planet (each claims a distinct one).
"""
import random

from sqlalchemy.orm import joinedload

from game.combat import ShipCombatStats, resolve_ship_vs_garrison
from game.constants import (
    GARRISON_ATK_DEF_BONUS,
    GARRISON_BASE_HP,
    GARRISON_HP_PER_LEVEL,
    GARRISON_HP_PER_STABILITY,
    GARRISON_WATCH_PER_LEVEL,
)
from game.economy import (
    effective_attack,
    effective_cloaking,
    effective_defense,
    effective_sensors,
    engine_speed,
)
from game.galaxy_generation import DORONZO_EMPIRE_USERNAME, doronzo_defender_name
from game.graph import dijkstra_distances, dijkstra_path
from game.protection import is_novice_protected
from game.ticks import start_travel
from models import Planet, Player, Ship
from repositories.notifications import add_notification
from api.announcement_messages import doronzo_offensive_conquered
from api.notification_messages import planet_conquered_notice, planet_conquest_repelled_notice
from api.services.concurrency import lock_planet, lock_ship
from api.services.doronzo_state_service import enforce_doronzo_last_planet_capital
from api.services.telegram_announce_service import announce


def _eligible_targets(db, npc_id: int) -> list[Planet]:
    """Player-occupied planets the offensive may attack: owned by a real player (not the Doronzo
    NPC), not a tutorial colony, not a capital, and not owned by a novice-protected player."""
    rows = (
        db.query(Planet)
        .options(joinedload(Planet.owner))
        .filter(
            Planet.owner_id.isnot(None),
            Planet.owner_id != npc_id,
            Planet.tutorial_owner_id.is_(None),
            Planet.is_capital.is_(False),
        )
        .all()
    )
    return [p for p in rows if not is_novice_protected(p.owner)]


def _is_attackable(db, planet: Planet, npc_id: int) -> bool:
    """Re-validate a target under the lock: ownership/flags may have changed since selection."""
    owner = db.get(Player, planet.owner_id) if planet.owner_id else None
    return not (
        owner is None
        or owner.id == npc_id
        or planet.is_capital
        or planet.tutorial_owner_id is not None
        or is_novice_protected(owner)
    )


def _idle_defenders(db, npc_id: int) -> list[Ship]:
    """Idle Doronzo ships parked in orbit of one of the empire's own planets — the defenders that
    can be sent raiding. Excludes ships already traveling and raiders sitting at a non-Doronzo
    node (e.g. a failed raid left on a player's world)."""
    doronzo_node_ids = {
        nid for (nid,) in db.query(Planet.node_id).filter(Planet.owner_id == npc_id).all()
    }
    if not doronzo_node_ids:
        return []
    return (
        db.query(Ship)
        .filter(
            Ship.owner_id == npc_id,
            Ship.arrival_epoch_seconds == 0,
            Ship.current_node_id.in_(doronzo_node_ids),
        )
        .all()
    )


def _doronzo_attack_stats(db, ship: Ship) -> ShipCombatStats:
    """Combat stats of a Doronzo ship raiding a planet (aggressive: it is on the offensive)."""
    return ShipCombatStats(
        atk=effective_attack(db, ship),
        defense=effective_defense(db, ship),
        sensors=effective_sensors(db, ship),
        speed=engine_speed(db, ship),
        cloak=effective_cloaking(db, ship),
        stance="aggressive",
    )


def _garrison_stats(planet: Planet) -> tuple[ShipCombatStats, int]:
    """Garrison combat stats and HP for the target planet, matching conquer_planet."""
    level = max(0, planet.level or 0)
    stability = max(0, planet.stability or 0)
    garrison_hp = GARRISON_BASE_HP + level * GARRISON_HP_PER_LEVEL + stability * GARRISON_HP_PER_STABILITY
    stats = ShipCombatStats(
        atk=level + GARRISON_ATK_DEF_BONUS,
        defense=level + GARRISON_ATK_DEF_BONUS,
        sensors=level * GARRISON_WATCH_PER_LEVEL,  # home "watch"
        speed=0,
        cloak=0,
        stance="neutral",
    )
    return stats, garrison_hp


def _nearest_unclaimed_target(distances: dict, targets_by_node: dict, claimed: set, origin_node: int):
    """The eligible target nearest to origin_node by travel distance that no other raider has
    already claimed this run. Returns the target node id, or None if none is reachable."""
    best_node = None
    best_dist = None
    for node_id in targets_by_node:
        if node_id in claimed or node_id == origin_node:
            continue
        d = distances.get(node_id)
        if d is None:
            continue
        if best_dist is None or d < best_dist:
            best_dist = d
            best_node = node_id
    return best_node


def run_doronzo_offensive(db, now: int) -> int:
    """Run one Doronzo offensive: idle Doronzo defenders set out to raid the nearest player worlds,
    each traveling to its target like any ship (no teleport). The garrison fight and conquest happen
    on arrival (resolve_doronzo_arrival). Returns the number of ships sent."""
    npc = db.query(Player).filter(Player.username == DORONZO_EMPIRE_USERNAME).first()
    if npc is None:
        return 0
    candidates = _eligible_targets(db, npc.id)
    if not candidates:
        return 0
    raiders = _idle_defenders(db, npc.id)
    if not raiders:
        return 0
    # Send at most one raider per real player (positive ids; NPCs are negative), so the offensive
    # scales with the player base instead of a fixed cap.
    max_raiders = db.query(Player).filter(Player.id > 0).count()
    raiders = random.sample(raiders, min(max_raiders, len(raiders)))

    targets_by_node = {p.node_id: p for p in candidates}
    # A Doronzo ship's name tracks the node it is bound to ("Doronzo Sentinel #<node_id>", which is
    # UNIQUE in ships.name). Reserve every node a Doronzo ship already sits on or is heading to, so
    # this wave neither double-targets it nor renames a raider onto a name another ship still holds.
    claimed: set[int] = set()
    for cur, dest in db.query(Ship.current_node_id, Ship.destination_node_id).filter(
        Ship.owner_id == npc.id
    ).all():
        if cur is not None:
            claimed.add(cur)
        if dest is not None:
            claimed.add(dest)
    dispatched = 0
    for raider in raiders:
        ship = lock_ship(db, raider)
        if ship is None or ship.arrival_epoch_seconds != 0 or ship.current_node_id is None:
            continue
        if engine_speed(db, ship) <= 0:
            continue
        distances = dijkstra_distances(db, ship.current_node_id)
        target_node = _nearest_unclaimed_target(distances, targets_by_node, claimed, ship.current_node_id)
        if target_node is None:
            continue
        planet = lock_planet(db, targets_by_node[target_node])
        if planet is None or not _is_attackable(db, planet, npc.id):
            continue
        path = dijkstra_path(db, ship.current_node_id, target_node)
        if not path or len(path) < 2:
            continue
        # Strip the home world of its defender for the raid: stamp its death clock so it stays
        # uncovered until the respawn cooldown rather than being re-seeded on the next tick.
        home = db.query(Planet).filter(Planet.node_id == ship.current_node_id).first()
        if home is not None and home.owner_id == npc.id:
            home.doronzo_defender_died_at = now
        start_travel(db, ship, path, now)
        # The raider's name follows it to the world it is now bound for, freeing its old "#home"
        # name so the seeder can re-garrison home without a uq_ships_name clash. target_node is
        # unclaimed (above), so the new name is free.
        ship.name = doronzo_defender_name(target_node)
        claimed.add(target_node)
        dispatched += 1
    db.flush()
    return dispatched


def resolve_doronzo_arrival(db, ship: Ship, now: int) -> bool:
    """Resolve a Doronzo raider's arrival at its target: fight the planet garrison and, on a win,
    conquer it for the empire. Called once from finalize_ship_arrival when a Doronzo ship completes
    its trip. The ship fights with its real HP (so it takes damage) and stays in orbit afterwards —
    as the new garrison if it won, or as a disabled (1-HP) derelict the player can finish off if the
    garrison repelled it. Returns True when a planet was conquered (so the tick refreshes the map)."""
    npc = db.query(Player).filter(Player.username == DORONZO_EMPIRE_USERNAME).first()
    if npc is None or ship.owner_id != npc.id:
        return False
    target = db.query(Planet).filter(Planet.node_id == ship.current_node_id).first()
    if target is None:
        return False
    planet = lock_planet(db, target)
    if planet is None or not _is_attackable(db, planet, npc.id):
        return False
    owner = db.get(Player, planet.owner_id)
    planet_name = planet.node.name or f"node #{planet.node_id}"
    garrison_stats, garrison_hp = _garrison_stats(planet)
    combat = resolve_ship_vs_garrison(ship, _doronzo_attack_stats(db, ship), garrison_stats, garrison_hp)
    if not combat.success:
        add_notification(db, owner.id, planet_conquest_repelled_notice(planet_name, npc.username))
        return False
    planet.owner_id = npc.id
    planet.is_capital = False
    planet.last_mine_check = now
    planet.doronzo_defender_died_at = None  # this raider now garrisons it; no respawn needed
    add_notification(db, owner.id, planet_conquered_notice(planet_name, npc.username))
    announce(db, doronzo_offensive_conquered(ship.name, planet_name, owner.username))
    enforce_doronzo_last_planet_capital(db)
    return True
