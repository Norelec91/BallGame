"""Periodic NPC offensive: a hostile NPC player raids player worlds and claims neutral ones.

Driven by the background tick (api/services/tick_service.py) once every npc_player.offensive_interval_
seconds. Each run, a few idle NPC defenders set out toward the *nearest* eligible planet from where
they sit — a player-occupied world to conquer, or an unclaimed neutral world to claim. Instead of
teleporting, each ship travels to its target like any player ship (start_travel), and the outcome is
resolved when it arrives (resolve_npc_arrival, from finalize_ship_arrival): an owned world is taken
by beating its garrison (a loss leaves the raider disabled in orbit for the player to finish off); an
unclaimed world is taken uncontested. Either way the raider stays in orbit as the new garrison.
Capitals, tutorial colonies, and novice-protected players are off limits, and two raiders never
target the same planet (each claims a distinct one).

All NPCs share this logic; they differ only by the NPCPlayer config (game/npc_players.py) — including
which targets they may attack (real players, rival NPCs, or both).
"""
import random

from sqlalchemy import and_, or_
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
from game.npc_players import NPCPlayer, defender_name, planet_name
from game.graph import dijkstra_distances, dijkstra_path
from game.planets import init_planet_timestamps
from game.protection import is_novice_protected
from game.ticks import start_travel
from models import Planet, Player, Ship
from repositories.notifications import add_notification
from api.announcement_messages import npc_offensive_conquered
from api.notification_messages import planet_conquered_notice, planet_conquest_repelled_notice
from api.services.concurrency import lock_planet, lock_ship
from api.services.npc_player_service import enforce_npc_last_planet_capital, npc_player_of_owner
from api.services.telegram_announce_service import announce


def _eligible_targets(db, npc_id: int, attack_npcs: bool, attack_players: bool) -> list[Planet]:
    """Planets the offensive may go for: an unclaimed neutral world to claim, plus — depending on the
    NPC's flags — a real player's world (attack_players) and/or a rival NPC's world (attack_npcs).
    Tutorial colonies, capitals, the NPC's own worlds, and novice-protected players' worlds are
    excluded. Neutral worlds are always eligible regardless of the flags."""
    clauses = [Planet.owner_id.is_(None)]  # an unclaimed neutral world is always claimable
    if attack_players:
        clauses.append(Planet.owner_id >= 0)  # real players keep positive ids
    if attack_npcs:
        clauses.append(and_(Planet.owner_id < 0, Planet.owner_id != npc_id))  # other NPCs
    rows = (
        db.query(Planet)
        .options(joinedload(Planet.owner))
        .filter(
            Planet.tutorial_owner_id.is_(None),
            Planet.is_capital.is_(False),
            or_(*clauses),
        )
        .all()
    )
    return [p for p in rows if p.owner is None or not is_novice_protected(p.owner)]


def _is_valid_target(db, planet: Planet, npc_id: int, attack_npcs: bool, attack_players: bool) -> bool:
    """Re-validate a target under the lock (ownership/flags may have changed since selection). An
    unclaimed, non-tutorial world is a valid claim target; an owned one is valid only if not the
    NPC's own, not a capital/tutorial colony, and not under novice protection. A real player's world
    is valid only when attack_players is True; a rival NPC's world only when attack_npcs is True."""
    if planet.is_capital or planet.tutorial_owner_id is not None:
        return False
    if planet.owner_id is None:
        return True  # unclaimed neutral world: the NPC can claim it uncontested
    owner = db.get(Player, planet.owner_id)
    if owner is None or owner.id == npc_id:
        return False
    if owner.id >= 0:  # a real player
        if not attack_players:
            return False
        return not is_novice_protected(owner)
    # another NPC (negative id)
    return attack_npcs


def _idle_defenders(db, npc_id: int) -> list[Ship]:
    """Idle NPC ships parked in orbit of one of the NPC's own planets — the defenders that can be
    sent raiding. Excludes ships already traveling and raiders sitting at a non-NPC node (e.g. a
    failed raid left on a player's world)."""
    npc_node_ids = {
        nid for (nid,) in db.query(Planet.node_id).filter(Planet.owner_id == npc_id).all()
    }
    if not npc_node_ids:
        return []
    return (
        db.query(Ship)
        .filter(
            Ship.owner_id == npc_id,
            Ship.arrival_epoch_seconds == 0,
            Ship.current_node_id.in_(npc_node_ids),
        )
        .all()
    )


def _attack_stats(db, ship: Ship) -> ShipCombatStats:
    """Combat stats of an NPC ship raiding a planet (aggressive: it is on the offensive)."""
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


def run_npc_offensive(db, npc_player: NPCPlayer, now: int) -> int:
    """Run one offensive for the given NPC: a few idle defenders set out toward the nearest eligible
    world — a player world to conquer or a neutral one to claim — traveling there like any ship (no
    teleport). The outcome is resolved on arrival (resolve_npc_arrival). Returns the ships sent."""
    npc = db.query(Player).filter(Player.username == npc_player.username).first()
    if npc is None:
        return 0
    candidates = _eligible_targets(db, npc.id, npc_player.can_attack_npcs, npc_player.can_attack_players)
    if not candidates:
        return 0
    raiders = _idle_defenders(db, npc.id)
    if not raiders:
        return 0
    raiders = random.sample(raiders, min(npc_player.offensive_count, len(raiders)))

    targets_by_node = {p.node_id: p for p in candidates}
    # An NPC ship's name tracks the node it is bound to ("<prefix> <suffix> #<node_id>", which is
    # UNIQUE in ships.name). Reserve every node an NPC ship already sits on or is heading to, so this
    # wave neither double-targets it nor renames a raider onto a name another ship still holds.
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
        if planet is None or not _is_valid_target(
            db, planet, npc.id, npc_player.can_attack_npcs, npc_player.can_attack_players
        ):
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
        ship.name = defender_name(npc_player, target_node)
        claimed.add(target_node)
        dispatched += 1
    db.flush()
    return dispatched


def resolve_npc_arrival(db, ship: Ship, now: int) -> bool:
    """Resolve an NPC raider's arrival at its target. Called once from finalize_ship_arrival when an
    NPC ship completes its trip (self-gates: a no-op for any non-NPC ship). An unclaimed world is
    taken uncontested; a player world is taken by beating its garrison — the ship fights with its
    real HP (so it takes damage) and, on a loss, is left disabled (1 HP) in orbit for the player to
    finish off. Either way a win leaves the raider in orbit as the new garrison. Returns True when a
    planet changed hands (tick refreshes)."""
    npc_player = npc_player_of_owner(db, ship.owner_id)
    if npc_player is None:
        return False
    npc = db.query(Player).filter(Player.username == npc_player.username).first()
    if npc is None or ship.owner_id != npc.id:
        return False
    target = db.query(Planet).filter(Planet.node_id == ship.current_node_id).first()
    if target is None:
        return False
    planet = lock_planet(db, target)
    if planet is None or not _is_valid_target(
        db, planet, npc.id, npc_player.can_attack_npcs, npc_player.can_attack_players
    ):
        return False
    planet_label = planet.node.name or f"node #{planet.node_id}"

    if planet.owner_id is None:
        # Unclaimed neutral world: the NPC takes it uncontested (no garrison to fight, no one to
        # notify). init_planet_timestamps starts its mining/decay clocks from now.
        planet.owner_id = npc.id
        planet.is_capital = False
        init_planet_timestamps(planet, now)
        planet.doronzo_defender_died_at = None
        # A claimed neutral world takes the NPC's reserved core name (<prefix>-<node_id>) — a pure
        # function of the node id, so it is unique and matches the seeded-core convention instead of
        # staying blank. Worlds taken from a player/rival NPC keep their existing name.
        if planet.node is not None:
            planet.node.name = planet_name(npc_player, planet.node_id)
        enforce_npc_last_planet_capital(db, npc_player)
        return True

    # Occupied world (a player's, or — when attack_npcs — a rival NPC's): fight the garrison.
    owner = db.get(Player, planet.owner_id)
    losing_npc = npc_player_of_owner(db, planet.owner_id)  # the rival NPC losing this world, if any
    garrison_stats, garrison_hp = _garrison_stats(planet)
    combat = resolve_ship_vs_garrison(ship, _attack_stats(db, ship), garrison_stats, garrison_hp)
    if not combat.success:
        if owner is not None and owner.id >= 0:  # only a real player reads notifications
            add_notification(db, owner.id, planet_conquest_repelled_notice(planet_label, npc.username))
        return False
    planet.owner_id = npc.id
    planet.is_capital = False
    planet.last_mine_check = now
    planet.doronzo_defender_died_at = None  # this raider now garrisons it; no respawn needed
    if owner is not None:
        if owner.id >= 0:  # only a real player reads notifications
            add_notification(db, owner.id, planet_conquered_notice(planet_label, npc.username))
        announce(db, npc_offensive_conquered(npc_player.announce_name, ship.name, planet_label, owner.username))
    enforce_npc_last_planet_capital(db, npc_player)
    # The rival NPC just lost a world: re-assert its last-planet capital protection too, so it is
    # never wiped out (its capital is already off limits to targeting).
    if losing_npc is not None and losing_npc.key != npc_player.key:
        enforce_npc_last_planet_capital(db, losing_npc)
    return True
