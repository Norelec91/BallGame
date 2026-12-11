"""NPC hunter: each NPC player runs a single ship that plays like a very aggressive player.

Driven by the background tick (api/services/tick_service.py) on every pass. Whenever the NPC's ship is
idle (docked, not a wreck) it acts, in this order:

1. **Repair or retreat.** Docked on one of its own worlds it repairs to full for free; below
   NPC_RETREAT_HP_FRACTION of its hull anywhere else it heads for the nearest of its worlds first.
2. **Fight.** An attackable enemy ship docked at the same node is attacked like a player PvP attack
   (attack_ship, aggressive stance): a win leaves it a 1-HP wreck and loots its hold.
3. **Conquer.** If it sits on a world it may take, it takes it: an unclaimed world uncontested (only
   while it owns fewer than npc_player.max_claimed_planets), an owned one by beating its garrison.
During its working hours (npc_player.work_hours, local GAME_TIMEZONE time) it attacks and conquers
nothing: it goes home and repairs. Leaving for work and coming back are announced in the chats.

4. **Hunt.** Otherwise it sets out (start_travel, like any ship) toward the nearest target — an
   attackable ship or a world it may take; with nothing to hunt it goes home.

It is hostile to everyone (relationships are ignored), and like any player it never touches an ally in
its faction (npc_player.faction_tag), a novice-protected player, a sanctuary or a capital. A beaten NPC ship is not destroyed: like a player's
it is left a 1-HP wreck that can be looted, and it repairs itself in place npc_player.respawn_seconds
after it was wrecked (npc_player_state.wrecked_at), then resumes the hunt. NPC worlds have no defender
ship: only their garrison.
"""
import logging
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import HTTPException
from sqlalchemy.orm import joinedload

from game.combat import ShipCombatStats, resolve_ship_vs_garrison
from game.constants import (
    GARRISON_ATK_DEF_BONUS,
    GARRISON_BASE_HP,
    GARRISON_HP_PER_LEVEL,
    GARRISON_WATCH_PER_LEVEL,
    GAME_TIMEZONE,
    NPC_RETREAT_HP_FRACTION,
)
from game.economy import (
    effective_attack,
    effective_cloaking,
    effective_defense,
    effective_sensors,
    engine_speed,
)
from game.npc_players import NPCPlayer, is_at_work, planet_name
from game.graph import dijkstra_distances, dijkstra_path
from game.planets import init_planet_timestamps
from game.protection import is_novice_protected, same_faction
from game.ticks import start_travel
from models import Faction, NPCPlayerState, Planet, Player, Ship
from repositories.notifications import add_notification
from api.announcement_messages import npc_back_from_work, npc_off_to_work, planet_conquered
from api.notification_messages import (
    faction_deputy_notice,
    planet_conquered_notice,
    planet_conquest_repelled_notice,
)
from api.services.concurrency import lock_planet, lock_ship
from api.services.planet_events import publish_planet_ownership
from api.services.npc_player_service import enforce_npc_last_planet_capital, npc_player_of_owner
from api.services.telegram_announce_service import announce

logger = logging.getLogger(__name__)


# ── targets ────────────────────────────────────────────────────────────────────────────────────────
def _sanctuary_nodes(db) -> set[int]:
    return {nid for (nid,) in db.query(Planet.node_id).filter(Planet.is_sanctuary.is_(True)).all()}


def _attackable_owner(owner: Optional[Player], npc_player: NPCPlayer, npc: Player) -> bool:
    """Whether this NPC may attack what `owner` holds — the same rules as a player's attack: never
    itself or an ally (same_faction), a real player only when can_attack_players and not
    novice-protected, a rival NPC only when can_attack_npcs."""
    if owner is None or owner.id == npc.id or same_faction(owner, npc):
        return False
    if owner.id >= 0:
        return npc_player.can_attack_players and not is_novice_protected(owner)
    return npc_player.can_attack_npcs


def _target_ships(db, npc_player: NPCPlayer, npc: Player) -> list[Ship]:
    """Enemy ships worth attacking: docked (not traveling), not already a wreck, not at a sanctuary,
    and owned by someone this NPC may attack."""
    sanctuaries = _sanctuary_nodes(db)
    rows = (
        db.query(Ship)
        .options(joinedload(Ship.owner))
        .filter(
            Ship.owner_id.isnot(None),
            Ship.owner_id != npc.id,
            Ship.arrival_epoch_seconds == 0,
            Ship.current_node_id.isnot(None),
            Ship.hp > 1,
        )
        .all()
    )
    return [
        s for s in rows
        if s.current_node_id not in sanctuaries and _attackable_owner(s.owner, npc_player, npc)
    ]


def _may_take(db, planet: Planet, npc_player: NPCPlayer, npc: Player, owned: int) -> bool:
    """Whether this NPC may take `planet` now: never a capital, a sanctuary or its own; an unclaimed
    world only when can_claim and it owns fewer than max_claimed_planets; an owned one only from an
    owner it may attack."""
    if planet.is_capital or planet.is_sanctuary:
        return False
    if planet.owner_id is None:
        return npc_player.can_claim and owned < npc_player.max_claimed_planets
    return _attackable_owner(db.get(Player, planet.owner_id), npc_player, npc)


def _target_planets(db, npc_player: NPCPlayer, npc: Player, owned: int) -> list[Planet]:
    rows = (
        db.query(Planet)
        .filter(Planet.is_capital.is_(False), Planet.is_sanctuary.is_(False))
        .filter((Planet.owner_id.is_(None)) | (Planet.owner_id != npc.id))
        .all()
    )
    return [p for p in rows if _may_take(db, p, npc_player, npc, owned)]


# ── actions ────────────────────────────────────────────────────────────────────────────────────────
def _attack_stats(db, ship: Ship) -> ShipCombatStats:
    """Combat stats of an NPC ship assaulting a planet (aggressive: it is on the offensive)."""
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
    garrison_hp = GARRISON_BASE_HP + level * GARRISON_HP_PER_LEVEL
    stats = ShipCombatStats(
        atk=level + GARRISON_ATK_DEF_BONUS,
        defense=level + GARRISON_ATK_DEF_BONUS,
        sensors=level * GARRISON_WATCH_PER_LEVEL,  # home "watch"
        speed=0,
        cloak=0,
        stance="neutral",
    )
    return stats, garrison_hp


def _attack_here(db, ship: Ship, targets: list[Ship]) -> bool:
    """Attack the first attackable enemy ship docked at the NPC ship's node, through the player PvP
    path (attack_ship). Returns True if a fight took place."""
    from api.services.ship_action_service import attack_ship

    for target in targets:
        if target.current_node_id != ship.current_node_id:
            continue
        try:
            attack_ship(db, ship, target.id, "aggressive")
        except HTTPException as exc:   # a rule changed under us (protection, sanctuary, ...): skip it
            logger.debug("NPC attack on ship %d refused: %s", target.id, exc.detail)
            continue
        return True
    return False


def _take_planet(db, ship: Ship, planet: Planet, npc_player: NPCPlayer, npc: Player, now: int) -> bool:
    """Take the world the NPC ship sits on: an unclaimed one uncontested, an owned one by beating its
    garrison (the ship fights with its real HP; a loss leaves it a 1-HP wreck). Returns True when the
    world changed hands."""
    planet_label = planet.node.name or f"node #{planet.node_id}"

    if planet.owner_id is None:
        planet.owner_id = npc.id
        planet.is_capital = False
        init_planet_timestamps(planet, now)
        # A claimed neutral world takes the NPC's reserved core name (<prefix>-<node_id>).
        if planet.node is not None:
            planet.node.name = planet_name(npc_player, planet.node_id)
        enforce_npc_last_planet_capital(db, npc_player)
        publish_planet_ownership(db, planet, None)
        return True

    prev_owner_id = planet.owner_id
    owner = db.get(Player, planet.owner_id)
    garrison_stats, garrison_hp = _garrison_stats(planet)
    combat = resolve_ship_vs_garrison(ship, _attack_stats(db, ship), garrison_stats, garrison_hp)
    if not combat.success:
        if owner is not None and owner.id >= 0:  # only a real player reads notifications
            add_notification(db, owner.id, planet_conquest_repelled_notice(planet_label, npc.username))
        return False
    planet.owner_id = npc.id
    planet.is_capital = False
    planet.last_mine_check = now
    # An unnamed conquered world takes this NPC's reserved core name; a named one keeps it as a trophy.
    if planet.node is not None and not planet.node.name:
        planet.node.name = planet_name(npc_player, planet.node_id)
        planet_label = planet.node.name
    if owner is not None:
        if owner.id >= 0:
            add_notification(db, owner.id, planet_conquered_notice(planet_label, npc.username))
        announce(db, planet_conquered(npc_player.announce_name, planet_label, owner.username))
    enforce_npc_last_planet_capital(db, npc_player)
    losing_npc = npc_player_of_owner(db, prev_owner_id)
    if losing_npc is not None and losing_npc.key != npc_player.key:
        enforce_npc_last_planet_capital(db, losing_npc)
    publish_planet_ownership(db, planet, prev_owner_id)
    return True


def _nearest(distances: dict, nodes, exclude: int) -> Optional[int]:
    best, best_d = None, None
    for node_id in nodes:
        if node_id == exclude:
            continue
        d = distances.get(node_id)
        if d is not None and (best_d is None or d < best_d):
            best, best_d = node_id, d
    return best


def _go(db, ship: Ship, node_id: Optional[int], now: int) -> bool:
    if node_id is None or engine_speed(db, ship) <= 0:
        return False
    path = dijkstra_path(db, ship.current_node_id, node_id)
    if not path or len(path) < 2:
        return False
    start_travel(db, ship, path, now)
    return True


def _publish(db, ship: Ship) -> None:
    try:
        from api.services.after_commit import publish_after_commit
        from api.services.tick_service import _ship_payload
        publish_after_commit(db, ship.owner_id, "ship", _ship_payload(db, ship))
    except Exception:
        pass


# ── the brain ──────────────────────────────────────────────────────────────────────────────────────
try:
    from zoneinfo import ZoneInfo
    _GAME_TZ = ZoneInfo(GAME_TIMEZONE)
except Exception:   # no tz database on this host: fall back to CET (no daylight saving)
    logger.warning("Time zone %s unavailable; NPC working hours use UTC+1", GAME_TIMEZONE)
    _GAME_TZ = timezone(timedelta(hours=1))


def _local_hour(now: int) -> int:
    return datetime.fromtimestamp(now, _GAME_TZ).hour


def _update_work(db, npc_player: NPCPlayer, state: NPCPlayerState, now: int) -> bool:
    """Track the NPC's working hours, announcing when it leaves for work and when it is back. Returns
    whether it is at work now."""
    at_work = is_at_work(npc_player, _local_hour(now))
    if at_work != bool(state.at_work):
        state.at_work = at_work
        announce(db, npc_off_to_work(npc_player.announce_name, npc_player.work_hours[1]) if at_work
                 else npc_back_from_work(npc_player.announce_name))
    return at_work


def _pin_faction(db, npc_player: NPCPlayer, npc: Player) -> None:
    """Keep the NPC the member and leader of its configured faction while that faction exists. The
    human leader it takes over from becomes the deputy (invites and kicks in its place)."""
    if not npc_player.faction_tag:
        return
    faction = db.query(Faction).filter(Faction.tag == npc_player.faction_tag).one_or_none()
    faction_id = faction.id if faction is not None else None
    if npc.faction_id != faction_id:
        npc.faction_id = faction_id
    if faction is not None and faction.leader_id != npc.id:
        old_leader_id = faction.leader_id
        faction.leader_id = npc.id
        if old_leader_id is not None and old_leader_id >= 0:
            faction.deputy_id = old_leader_id
            add_notification(db, old_leader_id, faction_deputy_notice(npc.username, faction.name),
                             push=True, toast=True)
        logger.info("%s now leads the faction %s", npc.username, faction.tag)
    db.flush()


def npc_ship(db, npc_id: int) -> Optional[Ship]:
    """The NPC's single ship (its lowest id), or None."""
    return db.query(Ship).filter(Ship.owner_id == npc_id).order_by(Ship.id.asc()).first()


def run_npc_hunter(db, npc_player: NPCPlayer, now: int) -> bool:
    """One pass of the NPC's ship (see the module docstring). Returns True when the galaxy changed
    visibly (a world changed hands, or the ship set out), so the tick broadcasts a refresh."""
    npc = db.query(Player).filter(Player.username == npc_player.username).first()
    if npc is None:
        return False
    _pin_faction(db, npc_player, npc)
    state = db.get(NPCPlayerState, npc_player.key)
    if state is None:
        state = NPCPlayerState(npc_player_key=npc_player.key, at_work=False)
        db.add(state)
    at_work = _update_work(db, npc_player, state, now)
    found = npc_ship(db, npc.id)
    ship = lock_ship(db, found) if found is not None else None
    if ship is None or ship.arrival_epoch_seconds != 0 or ship.current_node_id is None:
        return False

    # A wreck lies where it fell until it repairs itself.
    if ship.hp <= 1:
        if state.wrecked_at is None:
            state.wrecked_at = now
            return False
        if now - state.wrecked_at < npc_player.respawn_seconds:
            return False
        ship.hp = ship.hull
        _publish(db, ship)
    state.wrecked_at = None

    own_nodes = {nid for (nid,) in db.query(Planet.node_id).filter(Planet.owner_id == npc.id).all()}
    if ship.current_node_id in own_nodes and ship.hp < ship.hull:
        ship.hp = ship.hull   # free repair at home
        _publish(db, ship)
    if at_work or ship.hp < ship.hull * NPC_RETREAT_HP_FRACTION:
        if ship.current_node_id in own_nodes:
            return False   # home: resting (or at work) until it is time to hunt again
        distances = dijkstra_distances(db, ship.current_node_id)
        return _go(db, ship, _nearest(distances, own_nodes, ship.current_node_id), now)

    if db.query(Player.id).filter(Player.id >= 0).first() is None:
        return False   # nobody to play against

    # 1. Fight an enemy ship docked here.
    ships = _target_ships(db, npc_player, npc)
    if _attack_here(db, ship, ships):
        return True

    # 2. Take the world it sits on.
    owned = len(own_nodes)
    here = db.query(Planet).filter(Planet.node_id == ship.current_node_id).first()
    if here is not None:
        planet = lock_planet(db, here)
        if planet is not None and _may_take(db, planet, npc_player, npc, owned):
            return _take_planet(db, ship, planet, npc_player, npc, now)

    # 3. Hunt the nearest target; with nothing to hunt, go home.
    targets = {s.current_node_id for s in ships}
    targets |= {p.node_id for p in _target_planets(db, npc_player, npc, owned)}
    distances = dijkstra_distances(db, ship.current_node_id)
    target = _nearest(distances, targets, ship.current_node_id)
    if target is None and ship.current_node_id not in own_nodes:
        target = _nearest(distances, own_nodes, ship.current_node_id)
    moved = _go(db, ship, target, now)
    if moved:
        _publish(db, ship)
    return moved
