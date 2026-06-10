"""Hourly Doronzo Empire offensive: the NPC raids and conquers player worlds.

Driven by the background tick (api/services/tick_service.py) once every
DORONZO_OFFENSIVE_INTERVAL_SECONDS. Each run, a few random Doronzo ships assault distinct random
player-occupied planets; winning the garrison fight transfers the planet to the Doronzo Empire,
which then garrisons it like any other Doronzo world (so players can take it back). Capitals,
tutorial colonies, and novice-protected players are off limits, and two attackers never hit the
same planet (the targets are sampled distinct, one ship each).
"""
import random
from types import SimpleNamespace

from sqlalchemy import func
from sqlalchemy.orm import joinedload

from game.combat import ShipCombatStats, resolve_ship_vs_garrison
from game.constants import (
    DORONZO_OFFENSIVE_PLANET_COUNT,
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
from game.galaxy_generation import DORONZO_EMPIRE_USERNAME
from game.protection import is_novice_protected
from models import Planet, Player, Ship
from repositories.notifications import add_notification
from api.announcement_messages import doronzo_offensive_conquered
from api.notification_messages import planet_conquered_notice, planet_conquest_repelled_notice
from api.services.concurrency import lock_planet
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


def run_doronzo_offensive(db, now: int) -> int:
    """Run one Doronzo offensive: random Doronzo ships assault distinct random player planets,
    conquering each whose garrison they beat. Returns the number of planets conquered."""
    npc = db.query(Player).filter(Player.username == DORONZO_EMPIRE_USERNAME).first()
    if npc is None:
        return 0
    candidates = _eligible_targets(db, npc.id)
    if not candidates:
        return 0
    # Distinct targets (random.sample), one attacker each — two ships never hit the same planet.
    targets = random.sample(candidates, min(DORONZO_OFFENSIVE_PLANET_COUNT, len(candidates)))
    ships = (
        db.query(Ship)
        .filter(Ship.owner_id == npc.id)
        .order_by(func.random())
        .limit(len(targets))
        .all()
    )
    if not ships:
        return 0

    conquered = 0
    for ship, target in zip(ships, targets):
        planet = lock_planet(db, target)
        if planet is None:
            continue
        # Re-validate under the lock: ownership/flags may have changed since selection.
        owner = db.get(Player, planet.owner_id) if planet.owner_id else None
        if (
            owner is None
            or owner.id == npc.id
            or planet.is_capital
            or planet.tutorial_owner_id is not None
            or is_novice_protected(owner)
        ):
            continue
        planet_name = planet.node.name or f"node #{planet.node_id}"
        garrison_stats, garrison_hp = _garrison_stats(planet)
        # Abstract raid: fight with the ship's real stats but a throwaway HP proxy, so the actual
        # Doronzo ship (a defender stationed elsewhere) is never damaged by the offensive.
        proxy = SimpleNamespace(hp=ship.hull)
        combat = resolve_ship_vs_garrison(proxy, _doronzo_attack_stats(db, ship), garrison_stats, garrison_hp)
        if not combat.success:
            add_notification(db, owner.id, planet_conquest_repelled_notice(planet_name, npc.username))
            continue
        planet.owner_id = npc.id
        planet.is_capital = False
        planet.last_mine_check = now
        planet.doronzo_defender_died_at = None  # let the seeder garrison it promptly, no cooldown
        conquered += 1
        add_notification(db, owner.id, planet_conquered_notice(planet_name, npc.username))
        announce(db, doronzo_offensive_conquered(ship.name, planet_name, owner.username))
    db.flush()
    return conquered
