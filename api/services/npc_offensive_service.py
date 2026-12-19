"""NPC hunter: each NPC player runs a single ship that plays like a very aggressive player.

Driven by the background tick (api/services/tick_service.py) on every pass. Whenever the NPC's ship is
idle (docked, not a wreck) it acts, in this order:

1. **Repair or retreat.** It plays by the players' rules: docked on one of its own worlds it loads
   gray balls from the deposit (load_item) and repairs through repair_ship, paying like anyone else;
   below NPC_RETREAT_HP_FRACTION of its hull (a 1-HP wreck included) it first heads for the nearest of
   its worlds with enough gray balls to pay for the repair.
2. **Fight.** An attackable enemy ship docked at the same node is attacked like a player PvP attack
   (attack_ship, aggressive stance): a win leaves it a 1-HP wreck and loots its hold.
3. **Conquer.** If it sits on a world it may take, it takes it: an unclaimed world by paying the claim
   cost from its hold (only while it owns fewer than npc_player.max_claimed_planets; docked at home it
   loads those balls from the deposit, and it only targets an unclaimed world it can pay for), an owned
   one through the players' conquer_planet. A take refused without a fight sends it on to the next
   target rather than retrying in place.
During its working hours (npc_player.work_hours, local GAME_TIMEZONE time), and while its ship has no
attack charge left (game/stamina.py, the same limit as players), it attacks and conquers nothing: it
waits at home. Leaving for work and coming back are announced in the chats.

4. **Hunt.** Otherwise it sets out (start_travel, like any ship) toward the nearest target — an
   attackable ship or a world it may take; with nothing to hunt it goes home.

It is hostile to everyone (relationships are ignored), and like any player it never touches an ally in
its faction (npc_player.faction_tag), a novice-protected player, a sanctuary or a capital. A beaten NPC ship is not destroyed: like a player's
it is left a 1-HP wreck that can be looted, and like a player it limps home and pays for its repair.
NPC worlds have no defender ship: only their garrison.
"""
import logging
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import HTTPException
from sqlalchemy.orm import joinedload

from game.constants import CLAIM_BALL_COLOR, GAME_TIMEZONE, NPC_RETREAT_HP_FRACTION, SHIP_BALL_COLOR
from game.economy import ball_capacity, claim_cost, engine_speed, ship_battery_capacity, ship_repair_cost
from game.galaxy_generation import next_npc_planet_name
from game.npc_players import NPCPlayer, is_at_work
from game.graph import dijkstra_distances, dijkstra_path
from game.planets import init_planet_timestamps
from game.protection import is_novice_protected, same_faction
from game.stamina import attack_charges, attack_energy_cost
from game.ticks import start_travel
from models import Faction, Item, ItemCatalog, NPCPlayerState, Planet, Player, Ship
from repositories.inventory import pay_ship_balls, planet_item_qty, planet_total_units, ship_item_qty
from repositories.items import find_or_create_balls_item
from repositories.notifications import add_notification
from repositories.ships import used_hold
from api.announcement_messages import npc_back_from_work, npc_off_to_work
from api.notification_messages import faction_deputy_notice
from api.services.concurrency import lock_planet, lock_ship
from api.services.planet_events import publish_planet_ownership
from api.services.npc_player_service import enforce_npc_last_planet_capital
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


def _may_take(db, planet: Planet, npc_player: NPCPlayer, npc: Player, owned: int,
              can_pay_claim: bool = True) -> bool:
    """Whether this NPC may take `planet` now: never a capital, a sanctuary or its own; an unclaimed
    world only when can_claim, it owns fewer than max_claimed_planets and its hold can pay the claim
    (can_pay_claim); an owned one only from an owner it may attack."""
    if planet.is_capital or planet.is_sanctuary:
        return False
    if planet.owner_id is None:
        return npc_player.can_claim and can_pay_claim and owned < npc_player.max_claimed_planets
    return _attackable_owner(db.get(Player, planet.owner_id), npc_player, npc)


def _target_planets(db, npc_player: NPCPlayer, npc: Player, owned: int,
                    can_pay_claim: bool = True) -> list[Planet]:
    rows = (
        db.query(Planet)
        .filter(Planet.is_capital.is_(False), Planet.is_sanctuary.is_(False))
        .filter((Planet.owner_id.is_(None)) | (Planet.owner_id != npc.id))
        .all()
    )
    return [p for p in rows if _may_take(db, p, npc_player, npc, owned, can_pay_claim)]


# ── actions ────────────────────────────────────────────────────────────────────────────────────────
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
    """Take the world the NPC ship sits on by the players' rules: an unclaimed one by paying the claim
    cost in gray balls, an owned one through conquer_planet (its garrison fight, notifications and
    announcements; a loss leaves the ship a 1-HP wreck). Every world taken is renamed "<n> - <prefix>".
    Returns True when the world changed hands."""
    from api.services.planet_action_service import conquer_planet

    if planet.owner_id is None:
        owned = db.query(Planet.id).filter(Planet.owner_id == npc.id).count()
        if not pay_ship_balls(db, ship, claim_cost(owned), color=CLAIM_BALL_COLOR):
            return False
        planet.owner_id = npc.id
        planet.is_capital = False
        init_planet_timestamps(planet, now)
        if planet.node is not None:
            planet.node.name = next_npc_planet_name(db, npc_player)
        enforce_npc_last_planet_capital(db, npc_player)
        publish_planet_ownership(db, planet, None)
        return True

    try:
        result = conquer_planet(db, ship, planet)
    except HTTPException as exc:   # a rule refused it (a defender in orbit, protection, ...)
        logger.debug("NPC conquest of planet %d refused: %s", planet.id, exc.detail)
        return False
    if not result.success:
        return False
    if planet.node is not None:   # renamed after conquer_planet, so its messages keep the old name
        planet.node.name = next_npc_planet_name(db, npc_player)
    enforce_npc_last_planet_capital(db, npc_player)
    return True


def _gray(db):
    return find_or_create_balls_item(db, SHIP_BALL_COLOR)


def _repair_at_home(db, ship: Ship, planet: Planet) -> bool:
    """Docked on one of its own worlds with a damaged hull: load the gray balls the repair needs from
    the deposit (load_item, like a player) and repair through repair_ship. Returns True when repaired."""
    from api.services.planet_action_service import load_item
    from api.services.ship_action_service import repair_ship

    gray = _gray(db)
    need = ship_repair_cost(ship.hull, ship.hp, True) - ship_item_qty(db, ship, gray)
    if need > 0:
        qty = min(need, planet_item_qty(db, planet, gray), max(0, ship.hold - used_hold(db, ship)))
        if qty > 0:
            try:
                load_item(db, ship, planet, gray.id, qty)
            except HTTPException as exc:
                logger.debug("NPC load refused: %s", exc.detail)
    try:
        repair_ship(db, ship)
    except HTTPException as exc:   # not enough gray balls here
        logger.debug("NPC repair refused: %s", exc.detail)
        return False
    return True


def _load_claim_balls(db, ship: Ship, planet: Planet, cost: int) -> None:
    """Docked on one of its own worlds: load from the deposit (load_item, like a player) the claim
    balls its hold still lacks to pay `cost` for the next unclaimed world."""
    from api.services.planet_action_service import load_item

    balls = find_or_create_balls_item(db, CLAIM_BALL_COLOR)
    need = cost - ship_item_qty(db, ship, balls)
    if need <= 0:
        return
    qty = min(need, planet_item_qty(db, planet, balls), max(0, ship.hold - used_hold(db, ship)))
    if qty > 0:
        try:
            load_item(db, ship, planet, balls.id, qty)
        except HTTPException as exc:
            logger.debug("NPC load refused: %s", exc.detail)


def _make_room_for_gray(db, ship: Ship, planet: Planet, wanted: int) -> None:
    """Docked at home with a full deposit: production stops when the whole deposit is full, so a
    world crammed with balls of another colour would never produce the gray ones the NPC pays with.
    Like a player, it throws away (destroy_item) balls of other colours, the largest stack first, until
    there is room for the `wanted` gray balls it still lacks."""
    from api.services.planet_action_service import destroy_item

    gray = find_or_create_balls_item(db, SHIP_BALL_COLOR)
    lacking = wanted - planet_item_qty(db, planet, gray) - ship_item_qty(db, ship, gray)
    room = ball_capacity(planet.level) - planet_total_units(db, planet)
    excess = lacking - room
    if excess <= 0:
        return
    stacks = (
        db.query(Item)
        .join(ItemCatalog, ItemCatalog.id == Item.catalog_id)
        .filter(Item.planet_id == planet.id, ItemCatalog.type.like("balls\\_%"),
                Item.catalog_id != gray.id)
        .order_by(Item.quantity.desc())
        .all()
    )
    for row in stacks:
        if excess <= 0:
            break
        qty = min(excess, row.quantity or 0)
        if qty <= 0:
            continue
        try:
            destroy_item(db, planet, row.id, qty)
        except HTTPException as exc:
            logger.debug("NPC destroy refused: %s", exc.detail)
            continue
        excess -= qty


def _repair_nodes(db, npc: Player, ship: Ship) -> set[int]:
    """Its worlds where it could pay for a full repair: the deposit plus what it carries covers it."""
    gray = _gray(db)
    need = ship_repair_cost(ship.hull, ship.hp, True) - ship_item_qty(db, ship, gray)
    rows = (
        db.query(Planet.node_id, Item.quantity)
        .join(Item, Item.planet_id == Planet.id)
        .filter(Planet.owner_id == npc.id, Item.catalog_id == gray.id)
        .all()
    )
    stock: dict[int, int] = {}
    for node_id, qty in rows:
        stock[node_id] = stock.get(node_id, 0) + (qty or 0)
    return {nid for nid, qty in stock.items() if qty >= need}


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

    state.wrecked_at = None   # no self-repair any more: a wreck pays for its repair like a player
    enforce_npc_last_planet_capital(db, npc_player)   # a last world always produces repair balls

    own_nodes = {nid for (nid,) in db.query(Planet.node_id).filter(Planet.owner_id == npc.id).all()}
    if ship.current_node_id in own_nodes:
        home = db.query(Planet).filter(Planet.node_id == ship.current_node_id).first()
        if home is not None:
            # Room in the deposit for the gray balls a repair and the next claim need.
            wanted = ship_repair_cost(ship.hull, ship.hp, True)
            if len(own_nodes) < npc_player.max_claimed_planets:
                wanted += claim_cost(len(own_nodes))
            _make_room_for_gray(db, ship, home, wanted)
            if ship.hp < ship.hull:
                _repair_at_home(db, ship, home)
    if ship.hp < ship.hull * NPC_RETREAT_HP_FRACTION:
        # Too damaged to hunt: limp to the nearest of its worlds that can pay for the repair.
        distances = dijkstra_distances(db, ship.current_node_id)
        dest = _nearest(distances, _repair_nodes(db, npc, ship), ship.current_node_id)
        if dest is None and ship.current_node_id not in own_nodes:
            dest = _nearest(distances, own_nodes, ship.current_node_id)
        moved = _go(db, ship, dest, now)
        if moved:
            _publish(db, ship)
        return moved
    # At work, or out of attack charges (game/stamina.py, the players' limit): no hunting, wait at home.
    if at_work or attack_charges(ship.attack_recharged_at or 0, now) < 1:
        if ship.current_node_id in own_nodes:
            return False
        distances = dijkstra_distances(db, ship.current_node_id)
        return _go(db, ship, _nearest(distances, own_nodes, ship.current_node_id), now)

    if db.query(Player.id).filter(Player.id >= 0).first() is None:
        return False   # nobody to play against
    if (ship.energy or 0) < attack_energy_cost(ship_battery_capacity(db, ship)):
        return False   # an attack needs half a battery: wait a few seconds for it to recharge

    # 1. Fight an enemy ship docked here.
    ships = _target_ships(db, npc_player, npc)
    if _attack_here(db, ship, ships):
        return True

    # 2. Take the world it sits on. Unclaimed worlds are paid from the hold like a player's claim:
    # at home it loads the balls for the next one, and it only goes for one it can pay.
    owned = len(own_nodes)
    cost = claim_cost(owned)
    here = db.query(Planet).filter(Planet.node_id == ship.current_node_id).first()
    if here is not None and ship.current_node_id in own_nodes and owned < npc_player.max_claimed_planets:
        _load_claim_balls(db, ship, here, cost)
    can_pay_claim = ship_item_qty(db, ship, find_or_create_balls_item(db, CLAIM_BALL_COLOR)) >= cost
    if here is not None:
        planet = lock_planet(db, here)
        if planet is not None and _may_take(db, planet, npc_player, npc, owned, can_pay_claim):
            charged_at = ship.attack_recharged_at
            if _take_planet(db, ship, planet, npc_player, npc, now):
                return True
            if ship.attack_recharged_at != charged_at:
                return True   # it fought and was repelled: the next pass retreats or goes on
            # Refused without a fight (it cannot pay, a defender in orbit, ...): move on to the next
            # target (the current node is never one) instead of retrying here on every pass.

    # 3. Hunt the nearest target; with nothing to hunt, go home.
    targets = {s.current_node_id for s in ships}
    targets |= {p.node_id for p in _target_planets(db, npc_player, npc, owned, can_pay_claim)}
    distances = dijkstra_distances(db, ship.current_node_id)
    target = _nearest(distances, targets, ship.current_node_id)
    if target is None and ship.current_node_id not in own_nodes:
        target = _nearest(distances, own_nodes, ship.current_node_id)
    moved = _go(db, ship, target, now)
    if moved:
        _publish(db, ship)
    return moved
