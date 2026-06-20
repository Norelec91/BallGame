"""Planet action service: terraform, load/unload items, attack, conquer,
claim, and bio purchases."""
import time
from dataclasses import dataclass
from typing import Optional

from fastapi import HTTPException

from game.biology import (
    BIO_ATTRS,
    add_bio_to_planet,
    apply_terraform_steps,
    bio_prerequisite_error,
    find_bio_on_planet,
    recalculate_stability,
)
from game.combat import ShipCombatStats, resolve_ship_vs_garrison
from game.constants import (
    BIO_ENERGY_COST,
    CLAIM_RED_BALL_COST,
    GARRISON_ATK_DEF_BONUS,
    GARRISON_BASE_HP,
    GARRISON_HP_PER_LEVEL,
    GARRISON_HP_PER_STABILITY,
    GARRISON_WATCH_PER_LEVEL,
    TERRAFORM_ENERGY_COST,
)
from game.economy import (
    ball_capacity,
    effective_attack,
    effective_cloaking,
    effective_defense,
    effective_sensors,
    engine_speed,
    ship_powered,
)
from game.galaxy_generation import is_reserved_planet_name
from game.planets import calculate_level, initialize_claimed_planet
from models import ItemCatalog, Planet, Player, Ship
from api.services.after_commit import broadcast_after_commit, publish_after_commit
from api.services.concurrency import lock_for_action
from api.services.npc_player_service import (
    enforce_npc_last_planet_capital,
    npc_player_of_owner,
    is_doronzo_owner,
    record_doronzo_conquest,
)
from api.services.relationship_service import apply_relationship_penalty
from api.schemas.limits import ITEM_NAME_MAX_LENGTH, PLANET_NAME_MAX_LENGTH
from repositories.inventory import (
    adjust_planet_item,
    adjust_ship_item,
    clamp_planet_deposit_to_capacity,
    pay_ship_balls,
    planet_item_qty,
    relocate_instances,
    ship_item_qty,
)
from repositories.events import record_event
from repositories.items import create_item_catalog_result, item_by_name
from repositories.notifications import add_notification
from repositories.ships import defender_ship_in_orbit, orbit_planet, used_hold
from api.notification_messages import (
    ascension_changed_notice,
    planet_conquered_notice,
    planet_conquest_repelled_notice,
    planet_conquest_report,
    terraform_attacked_notice,
)
from api.announcement_messages import (
    doronzo_planet_conquered,
    planet_claimed,
    planet_conquered,
    planet_conquest_repelled,
)
from api.services.telegram_announce_service import announce
from api.services.combat_helpers import (
    forfeit_protection,
    require_ready_to_fight,
    require_target_attackable,
)


@dataclass
class TerraformResult:
    attribute: str
    new_value: int
    old_level: int
    new_level: int
    stability_dropped: bool
    new_stability: int
    steps_done: int


@dataclass
class LoadUnloadResult:
    item_id: int
    item_name: str
    quantity_moved: int
    planet_qty_after: int
    ship_qty_after: int


@dataclass
class DestroyItemResult:
    item_id: int
    item_name: str
    quantity_destroyed: int
    quantity_remaining: int


@dataclass
class ConquerPlanetResult:
    success: bool
    new_owner_id: Optional[int]
    rounds: int
    ship_damage_taken: int
    message: str



def _apply_ascension(db, player_id: int, delta: int) -> None:
    if delta == 0:
        return
    actor = db.get(Player, player_id)
    if actor is not None:
        actor.ascension = (actor.ascension or 0) + delta
        add_notification(db, player_id, ascension_changed_notice(delta))
        try:
            publish_after_commit(db, player_id, "player", {"id": player_id, "ascension": actor.ascension})
        except Exception:
            pass


def _planet_name(planet: Planet) -> str:
    return planet.node.name if planet.node is not None else f"Planet {planet.id}"


def _get_ship_at_planet(db, ship: Ship, planet: Planet):
    if ship.arrival_epoch_seconds != 0:
        raise HTTPException(status_code=400, detail="Cannot act while traveling")
    actual_planet = orbit_planet(db, ship)
    if actual_planet is None or actual_planet.id != planet.id:
        raise HTTPException(status_code=400, detail="Ship is not orbiting this planet")


def _require_no_defender(db, planet: Planet, verb: str) -> None:
    defender = defender_ship_in_orbit(db, planet.node_id, planet.owner_id)
    if defender is not None:
        raise HTTPException(status_code=400, detail=f"Defender ship '{defender.name}' blocks {verb}")


def terraform(
    db,
    ship: Ship,
    planet: Planet,
    attribute: str,
    increase: bool,
    steps: int = 1,
    debug: bool = False,
) -> TerraformResult:
    ship, planet = lock_for_action(db, ship, planet)
    if ship is None or planet is None:
        raise HTTPException(status_code=404, detail="Ship or planet not found")
    if attribute not in ("atmosphere", "temperature"):
        raise HTTPException(status_code=400, detail="attribute must be 'atmosphere' or 'temperature'")
    if steps < 1:
        steps = 1

    _get_ship_at_planet(db, ship, planet)

    if ship.terraform_id is None:
        raise HTTPException(status_code=400, detail="Ship has no terraform module")
    if not ship_powered(db, ship):
        raise HTTPException(status_code=400, detail="Insufficient energy to terraform")
    cost = TERRAFORM_ENERGY_COST * steps
    if not debug:
        if (ship.energy or 0) < cost:
            raise HTTPException(status_code=400, detail=f"Not enough energy (need {cost})")
        ship.energy -= cost
    if planet.is_capital and planet.owner_id != ship.owner_id:
        raise HTTPException(status_code=400, detail="Cannot terraform enemy capital")
    if planet.owner_id is not None and planet.owner_id != ship.owner_id:
        require_target_attackable(db, planet.owner_id, "terraformed")
        forfeit_protection(db, ship.owner_id)
        defender = defender_ship_in_orbit(db, planet.node_id, planet.owner_id)
        if defender is not None:
            raise HTTPException(status_code=400, detail=f"Defender ship {defender.name} blocks terraforming")

    old_stability = planet.stability
    old_bio_count = planet.grass + planet.plants + planet.trees + planet.herbivores + planet.carnivores

    result = apply_terraform_steps(planet, attribute, increase, steps)
    if result["steps_done"] == 0:
        limit = 100 if increase else 0
        raise HTTPException(status_code=400, detail=f"Already at limit {limit}")

    # Terraforming that lowers stability shrinks the deposit's capacity; the whole overflow is lost.
    if result["stability_dropped"]:
        clamp_planet_deposit_to_capacity(db, planet, ball_capacity(planet.stability))

    if planet.owner_id is not None and planet.owner_id != ship.owner_id:
        if result["new_level"] != result["old_level"] or result["stability_dropped"]:
            add_notification(
                db,
                planet.owner_id,
                terraform_attacked_notice(
                    _planet_name(planet),
                    result["old_level"],
                    result["new_level"],
                    result["stability_dropped"],
                    result["new_stability"],
                ),
            )

    new_bio_count = planet.grass + planet.plants + planet.trees + planet.herbivores + planet.carnivores
    _apply_ascension(db, ship.owner_id, result["new_level"] - result["old_level"])
    _apply_ascension(db, ship.owner_id, result["new_stability"] - old_stability)
    _apply_ascension(db, ship.owner_id, new_bio_count - old_bio_count)

    # Terraforming changes the planet's map appearance (atmosphere/temperature/level), which is
    # public, so broadcast it to everyone — otherwise other players' maps stay stale until a reload.
    try:
        from api.services.tick_service import _planet_payload

        broadcast_after_commit(db, "planet", _planet_payload(planet))
    except Exception:
        pass

    record_event(db, ship.owner_id, "first_terraform")

    return TerraformResult(
        attribute=attribute,
        new_value=getattr(planet, attribute),
        old_level=result["old_level"],
        new_level=result["new_level"],
        stability_dropped=result["stability_dropped"],
        new_stability=result["new_stability"],
        steps_done=result["steps_done"],
    )


def _transfer_item(db, ship: Ship, planet: Planet, item_id: int, quantity: int, *, to_ship: bool) -> LoadUnloadResult:
    ship, planet = lock_for_action(db, ship, planet)
    if ship is None or planet is None:
        raise HTTPException(status_code=404, detail="Ship or planet not found")
    if quantity <= 0:
        raise HTTPException(status_code=400, detail="quantity must be positive")

    _get_ship_at_planet(db, ship, planet)

    item = db.get(ItemCatalog, item_id)
    if item is None:
        raise HTTPException(status_code=404, detail="Item not found")

    if planet.owner_id != ship.owner_id:
        raise HTTPException(status_code=403, detail="Not your planet")

    source_qty = planet_item_qty(db, planet, item) if to_ship else ship_item_qty(db, ship, item)
    source_name = "Planet" if to_ship else "Ship"
    if source_qty < quantity:
        raise HTTPException(status_code=400, detail=f"{source_name} only has {source_qty} of this item")

    is_module = bool(item.ship_slot)
    if to_ship:
        free_hold = max(0, ship.hold - used_hold(db, ship))
        if quantity > free_hold:
            raise HTTPException(status_code=400, detail=f"Only {free_hold} hold space available")
        if is_module:
            relocate_instances(db, item, quantity, from_planet=planet, to_ship=ship)
        else:
            adjust_planet_item(db, planet, item, -quantity)
            adjust_ship_item(db, ship, item, quantity)
    else:
        if is_module:
            relocate_instances(db, item, quantity, from_ship=ship, to_planet=planet)
        else:
            adjust_ship_item(db, ship, item, -quantity)
            adjust_planet_item(db, planet, item, quantity)

    # Balls/items moved between planet and ship: notify the player so any open planet
    # and ship inventory views refresh their quantities (no SSE was emitted here before).
    try:
        from api.services.tick_service import _planet_payload, _ship_payload

        publish_after_commit(db, ship.owner_id, "ship", _ship_payload(db, ship))
        if planet.owner_id is not None:
            publish_after_commit(db, planet.owner_id, "planet", _planet_payload(planet))
    except Exception:
        pass

    return LoadUnloadResult(
        item_id=item_id,
        item_name=item.name,
        quantity_moved=quantity,
        planet_qty_after=planet_item_qty(db, planet, item),
        ship_qty_after=ship_item_qty(db, ship, item),
    )


def load_item(db, ship: Ship, planet: Planet, item_id: int, quantity: int) -> LoadUnloadResult:
    """Move items from planet to ship hold."""
    result = _transfer_item(db, ship, planet, item_id, quantity, to_ship=True)
    record_event(db, ship.owner_id, "first_cargo_load")
    return result


def unload_item(db, ship: Ship, planet: Planet, item_id: int, quantity: int) -> LoadUnloadResult:
    """Move items from ship hold to planet."""
    return _transfer_item(db, ship, planet, item_id, quantity, to_ship=False)


def destroy_item(db, planet: Planet, instance_id: int, quantity: int) -> DestroyItemResult:
    """Permanently remove up to `quantity` units of a deposit item (identified by its Item
    instance id) from the planet. Locks the planet through the lock_for_action chokepoint so the
    destruction is serialized with other actions; the row must live in this planet's deposit."""
    from models import Item

    planet = lock_for_action(db, planet)
    if planet is None:
        raise HTTPException(status_code=404, detail="Planet not found")
    if quantity <= 0:
        raise HTTPException(status_code=400, detail="quantity must be positive")
    row = (
        db.query(Item)
        .filter(Item.id == instance_id, Item.planet_id == planet.id)
        .with_for_update()
        .one_or_none()
    )
    if row is None:
        raise HTTPException(status_code=400, detail="Item not in planet deposit")
    cat = db.get(ItemCatalog, row.catalog_id)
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
        from api.services.tick_service import _planet_payload
        if planet.owner_id is not None:
            publish_after_commit(db, planet.owner_id, "planet", _planet_payload(planet))
    except Exception:
        pass
    return DestroyItemResult(
        item_id=catalog_id,
        item_name=item_name,
        quantity_destroyed=destroyed,
        quantity_remaining=remaining,
    )



def conquer_planet(db, ship: Ship, planet: Planet) -> ConquerPlanetResult:
    ship, planet = lock_for_action(db, ship, planet)
    if ship is None or planet is None:
        raise HTTPException(status_code=404, detail="Ship or planet not found")
    require_ready_to_fight(ship, "conquer")
    _get_ship_at_planet(db, ship, planet)

    if planet.owner_id is None:
        raise HTTPException(status_code=400, detail="Planet is unclaimed — claim it instead")
    if planet.owner_id == ship.owner_id:
        raise HTTPException(status_code=400, detail="Cannot conquer own planet")
    if planet.is_capital:
        raise HTTPException(status_code=400, detail="Cannot conquer enemy capital")
    if planet.is_sanctuary:
        raise HTTPException(status_code=400, detail="Cannot conquer a sanctuary")
    require_target_attackable(db, planet.owner_id, "conquered")
    forfeit_protection(db, ship.owner_id)
    # Attempting to conquer an NPC-owned world is a hostile act (whether it succeeds or is
    # repelled): lower the attacker's standing with that NPC by one step.
    target_npc = npc_player_of_owner(db, planet.owner_id)
    if target_npc is not None:
        apply_relationship_penalty(db, ship.owner_id, target_npc)
    _require_no_defender(db, planet, "conquest")
    if effective_attack(db, ship) == 0:
        raise HTTPException(status_code=400, detail="Ship has no weapon")

    level = max(0, planet.level or 0)
    stability = max(0, planet.stability or 0)
    garrison_hp = GARRISON_BASE_HP + level * GARRISON_HP_PER_LEVEL + stability * GARRISON_HP_PER_STABILITY
    garrison_atk = level + GARRISON_ATK_DEF_BONUS
    garrison_def = level + GARRISON_ATK_DEF_BONUS

    ship_stats = ShipCombatStats(
        atk=effective_attack(db, ship),
        defense=effective_defense(db, ship),
        sensors=effective_sensors(db, ship),
        speed=engine_speed(db, ship),
        cloak=effective_cloaking(db, ship),
        stance=getattr(ship, "stance", "defensive") or "defensive",
    )
    garrison_stats = ShipCombatStats(
        atk=garrison_atk,
        defense=garrison_def,
        sensors=level * GARRISON_WATCH_PER_LEVEL,  # home "watch": cloak a ship must beat to ambush
        speed=0,
        cloak=0,
        stance="neutral",
    )
    combat = resolve_ship_vs_garrison(ship, ship_stats, garrison_stats, garrison_hp)

    attacker = db.get(Player, ship.owner_id)
    attacker_name = attacker.username if attacker else "an enemy"

    if not combat.success:
        add_notification(
            db, ship.owner_id,
            planet_conquest_report(_planet_name(planet), False, combat.rounds, combat.ship_damage_taken, ambush=combat.ambush),
            push=False, toast=False,
        )
        if planet.owner_id is not None:
            add_notification(
                db, planet.owner_id,
                planet_conquest_repelled_notice(_planet_name(planet), attacker_name),
            )
            defender = db.get(Player, planet.owner_id)
            announce(
                db,
                planet_conquest_repelled(
                    defender.username if defender else "A player",
                    _planet_name(planet),
                    attacker_name,
                ),
            )
        return ConquerPlanetResult(
            success=False,
            new_owner_id=None,
            rounds=combat.rounds,
            ship_damage_taken=combat.ship_damage_taken,
            message=f"Garrison of \"{_planet_name(planet)}\" repelled the attack.",
        )

    old_owner_id = planet.owner_id
    conquered_npc = npc_player_of_owner(db, old_owner_id)
    was_doronzo_planet = is_doronzo_owner(db, old_owner_id)
    now = int(time.time())
    planet.owner_id = ship.owner_id
    planet.last_mine_check = now
    if was_doronzo_planet:
        # Doronzo-only conquest leaderboard (a special event, not generalized to other NPCs).
        record_doronzo_conquest(db, ship.owner_id, planet.id, now)
    if conquered_npc is not None:
        # The NPC just lost a world: if it is down to its last, make that one a capital so it
        # can never be wiped out entirely.
        enforce_npc_last_planet_capital(db, conquered_npc)

    add_notification(
        db, ship.owner_id,
        planet_conquest_report(_planet_name(planet), True, combat.rounds, combat.ship_damage_taken, ambush=combat.ambush),
        push=False, toast=False,
    )
    if old_owner_id is not None:
        add_notification(
            db, old_owner_id, planet_conquered_notice(_planet_name(planet), attacker_name)
        )

    if was_doronzo_planet:
        announce(db, doronzo_planet_conquered(attacker_name, _planet_name(planet)))
    else:
        defender = db.get(Player, old_owner_id) if old_owner_id is not None else None
        announce(
            db,
            planet_conquered(
                attacker_name,
                _planet_name(planet),
                defender.username if defender else "an unknown player",
            ),
        )

    try:
        from api.services.tick_service import _planet_payload
        from models import Ship as ShipModel
        payload = _planet_payload(planet)
        notified = {ship.owner_id}
        publish_after_commit(db, ship.owner_id, "planet", payload)
        if old_owner_id is not None and old_owner_id not in notified:
            publish_after_commit(db, old_owner_id, "planet", payload)
            notified.add(old_owner_id)
        for watcher in db.query(ShipModel).filter(
            ShipModel.current_node_id == planet.node_id,
            ShipModel.arrival_epoch_seconds == 0,
            ShipModel.id != ship.id,
        ).all():
            if watcher.owner_id and watcher.owner_id not in notified:
                publish_after_commit(db, watcher.owner_id, "planet", payload)
                notified.add(watcher.owner_id)
        broadcast_after_commit(db, "galaxy_updated", {})
    except Exception:
        pass

    record_event(db, ship.owner_id, "first_combat")

    return ConquerPlanetResult(
        success=True,
        new_owner_id=planet.owner_id,
        rounds=combat.rounds,
        ship_damage_taken=combat.ship_damage_taken,
        message=f"Planet \"{_planet_name(planet)}\" conquered.",
    )


def set_sanctuary(db, planet: Planet, on: bool) -> bool:
    """The GAME owner/admin toggles a planet's sanctuary safe zone on/off (any planet — owned or neutral).
    Propagates a 'planet' SSE delta to the planet owner (if any) and any ships present at the node (badges
    update live), then broadcasts galaxy_updated so clients refetch the static graph (which carries the
    flag). Returns the new is_sanctuary state."""
    planet = lock_for_action(db, planet)
    if planet is None:
        raise HTTPException(status_code=404, detail="Planet not found")
    planet.is_sanctuary = bool(on)
    db.flush()
    try:
        from api.services.tick_service import _planet_payload
        from models import Ship as ShipModel
        payload = _planet_payload(planet)
        notified = set()
        if planet.owner_id is not None:
            notified.add(planet.owner_id)
            publish_after_commit(db, planet.owner_id, "planet", payload)
        for watcher in db.query(ShipModel).filter(
            ShipModel.current_node_id == planet.node_id,
            ShipModel.arrival_epoch_seconds == 0,
        ).all():
            if watcher.owner_id and watcher.owner_id not in notified:
                publish_after_commit(db, watcher.owner_id, "planet", payload)
                notified.add(watcher.owner_id)
        broadcast_after_commit(db, "galaxy_updated", {})
    except Exception:
        pass
    return planet.is_sanctuary


@dataclass
class ClaimResult:
    planet_id: int
    name: str
    level: int
    node_id: int


@dataclass
class BuyBioResult:
    bio_type: str
    name: str
    count: int
    limit: int
    old_stability: int
    new_stability: int


def validate_planet_name(db, name: str, node_id: int) -> str:
    """Validate & normalize a planet name (shared by claim and rename). Returns the trimmed name or
    raises HTTPException. Enforces: required (non-empty), max length, not an NPC-reserved name, and
    unique across all named nodes (case-sensitive, excluding this node)."""
    name = (name or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="Planet name is required")
    if len(name) > PLANET_NAME_MAX_LENGTH:
        raise HTTPException(
            status_code=400,
            detail=f"Planet name must be {PLANET_NAME_MAX_LENGTH} characters or fewer",
        )
    if is_reserved_planet_name(name):
        raise HTTPException(status_code=400, detail=f"Name '{name}' is reserved")
    from models import SpaceNode
    existing_node = db.query(SpaceNode).filter(
        SpaceNode.name == name, SpaceNode.id != node_id
    ).first()
    if existing_node is not None:
        raise HTTPException(status_code=400, detail=f"Name '{name}' is already in use")
    return name


def claim_planet(db, ship: Ship, planet: Planet, name: str, debug: bool = False) -> ClaimResult:
    """Claim an unowned planet the ship is orbiting."""
    ship, planet = lock_for_action(db, ship, planet)
    if ship is None or planet is None:
        raise HTTPException(status_code=404, detail="Ship or planet not found")
    if ship.arrival_epoch_seconds != 0:
        raise HTTPException(status_code=400, detail="Cannot claim while traveling")
    actual_planet = orbit_planet(db, ship)
    if actual_planet is None or actual_planet.id != planet.id:
        raise HTTPException(status_code=400, detail="Ship is not orbiting this planet")
    if planet.owner_id is not None:
        raise HTTPException(status_code=400, detail="Planet is already owned")
    if planet.is_sanctuary:
        raise HTTPException(status_code=400, detail="Cannot claim a sanctuary")
    if planet.tutorial_owner_id is not None and planet.tutorial_owner_id != ship.owner_id:
        raise HTTPException(status_code=404, detail="Planet not found")

    name = validate_planet_name(db, name, planet.node_id)

    if not debug and not pay_ship_balls(db, ship, CLAIM_RED_BALL_COST, color="red"):
        raise HTTPException(
            status_code=400,
            detail=f"Not enough red balls in hold (need {CLAIM_RED_BALL_COST})",
        )

    initialize_claimed_planet(planet, ship.owner_id, name, int(time.time()))
    planet.tutorial_owner_id = None
    node = planet.node

    try:
        from api.services.tick_service import _planet_payload
        from models import Ship as ShipModel
        payload = _planet_payload(planet)
        notified = {ship.owner_id}
        publish_after_commit(db, ship.owner_id, "planet", payload)
        for watcher in db.query(ShipModel).filter(
            ShipModel.current_node_id == planet.node_id,
            ShipModel.arrival_epoch_seconds == 0,
            ShipModel.id != ship.id,
        ).all():
            if watcher.owner_id and watcher.owner_id not in notified:
                publish_after_commit(db, watcher.owner_id, "planet", payload)
                notified.add(watcher.owner_id)
        broadcast_after_commit(db, "galaxy_updated", {})
    except Exception:
        pass

    owner = db.get(Player, ship.owner_id)
    announce(db, planet_claimed(owner.username if owner else "A player", node.name))

    return ClaimResult(
        planet_id=planet.id,
        name=node.name,
        level=planet.level,
        node_id=node.id,
    )


def _generated_bio_name(db, planet: Planet, bio_type: str, next_count: int) -> str:
    prefix = BIO_ATTRS[bio_type][2]
    base = f"{prefix} {planet.id}-{next_count}"
    name = base
    suffix = 2
    while find_bio_on_planet(planet, name) is not None or item_by_name(db, name) is not None:
        name = f"{base}-{suffix}"
        suffix += 1
    return name


def buy_bio(db, ship: Ship, planet: Planet, bio_type: str, name: Optional[str] = None, debug: bool = False) -> BuyBioResult:
    """Buy a flora/fauna species for a planet, consuming energy from the ship."""
    ship, planet = lock_for_action(db, ship, planet)
    if ship is None or planet is None:
        raise HTTPException(status_code=404, detail="Ship or planet not found")
    _get_ship_at_planet(db, ship, planet)
    if ship.terraform_id is None:
        raise HTTPException(status_code=400, detail="Ship has no terraform module")
    if not ship_powered(db, ship):
        raise HTTPException(status_code=400, detail="Insufficient energy to terraform")
    if planet.is_capital and planet.owner_id != ship.owner_id:
        raise HTTPException(status_code=400, detail="Cannot buy bios on enemy capital")
    if planet.owner_id is not None and planet.owner_id != ship.owner_id:
        defender = defender_ship_in_orbit(db, planet.node_id, planet.owner_id)
        if defender is not None:
            raise HTTPException(status_code=400, detail=f"Defender ship '{defender.name}' blocks bio purchase")
    if bio_type not in BIO_ATTRS:
        raise HTTPException(
            status_code=400,
            detail=f"Unknown bio type '{bio_type}'; expected one of {sorted(BIO_ATTRS)}",
        )

    err = bio_prerequisite_error(planet, bio_type)
    if err:
        raise HTTPException(status_code=400, detail=err)

    count_attr = BIO_ATTRS[bio_type][0]
    current = getattr(planet, count_attr)
    limit = calculate_level(planet.atmosphere, planet.temperature)
    if current >= limit:
        raise HTTPException(status_code=400, detail=f"Bio limit reached for planet level {limit}")

    name = (name or "").strip() or _generated_bio_name(db, planet, bio_type, current + 1)
    if len(name) > ITEM_NAME_MAX_LENGTH:
        raise HTTPException(
            status_code=400,
            detail=f"Bio name must be {ITEM_NAME_MAX_LENGTH} characters or fewer",
        )
    if find_bio_on_planet(planet, name) is not None:
        raise HTTPException(status_code=400, detail=f"'{name}' already exists on this planet")
    if item_by_name(db, name) is not None:
        raise HTTPException(status_code=400, detail=f"Name '{name}' is already in use")

    if not debug:
        if (ship.energy or 0) < BIO_ENERGY_COST:
            raise HTTPException(status_code=400, detail=f"Not enough energy (need {BIO_ENERGY_COST})")
        ship.energy -= BIO_ENERGY_COST

    bio_item, created = create_item_catalog_result(
        db, name=name, type=bio_type, ship_slot=None, bonus=0, cost=0, owner_id=None
    )
    if not created or bio_item.type != bio_type or bio_item.ship_slot is not None:
        raise HTTPException(status_code=400, detail=f"Name '{name}' is already in use")
    add_bio_to_planet(planet, bio_type, name)
    old_stability, new_stability = recalculate_stability(planet)

    _apply_ascension(db, ship.owner_id, 1)
    _apply_ascension(db, ship.owner_id, new_stability - old_stability)

    # Adding biology changes the planet's map appearance (grass/plants/trees/herbivores/carnivores),
    # which is public, so broadcast it to everyone — otherwise other players' maps stay stale.
    try:
        from api.services.tick_service import _planet_payload

        broadcast_after_commit(db, "planet", _planet_payload(planet))
    except Exception:
        pass

    return BuyBioResult(
        bio_type=bio_type,
        name=name,
        count=current + 1,
        limit=limit,
        old_stability=old_stability,
        new_stability=new_stability,
    )
