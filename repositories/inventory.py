from sqlalchemy import text

from game.constants import BALL_COLORS
from models import Item, ItemCatalog
from repositories.items import find_or_create_balls_item
from repositories.ships import used_hold


# Inventory holdings live in the unified `items` table: one row per (location,
# catalog) stack. `item` arguments here are ItemCatalog rows (the type). Equipped
# modules use equipped_ship_id and are excluded from hold queries (ship_id is null).


def ship_item_qty(db, ship, item) -> int:
    return sum(r.quantity for r in db.query(Item).filter(Item.ship_id == ship.id, Item.catalog_id == item.id).all())


def planet_item_qty(db, planet, item) -> int:
    return sum(r.quantity for r in db.query(Item).filter(Item.planet_id == planet.id, Item.catalog_id == item.id).all())


def space_item_qty(db, node_id, item) -> int:
    return sum(r.quantity for r in db.query(Item).filter(Item.node_id == node_id, Item.catalog_id == item.id).all())


def _locked_item_rows(db, *conditions):
    return db.query(Item).filter(*conditions).order_by(Item.id).with_for_update().all()


def _lock_stack(db, location: str, location_id: int, catalog_id: int) -> None:
    """Serialize stack creation even when no item row exists yet.

    Row locks only protect existing rows. PostgreSQL advisory transaction locks cover
    the empty-stack case, so two concurrent requests cannot both create the first row.
    Modules can still create multiple physical rows through relocate_instances().
    """
    if db.bind.dialect.name != "postgresql":
        return
    db.execute(
        text("SELECT pg_advisory_xact_lock(hashtext(:key))"),
        {"key": f"item-stack:{location}:{int(location_id)}:{int(catalog_id)}"},
    )


def _adjust_qty(db, rows, make_row, delta: int):
    if delta == 0:
        return
    if delta > 0:
        row = rows[0] if rows else make_row()
        if not rows:
            db.add(row)
        row.quantity = (row.quantity or 0) + delta
        return

    remaining = -delta
    for row in rows:
        if remaining <= 0:
            break
        qty = row.quantity or 0
        take = min(qty, remaining)
        row.quantity = qty - take
        remaining -= take
        if row.quantity <= 0:
            db.delete(row)


def adjust_ship_item(db, ship, item, delta: int):
    _lock_stack(db, "ship", ship.id, item.id)
    rows = _locked_item_rows(db, Item.ship_id == ship.id, Item.catalog_id == item.id)
    _adjust_qty(db, rows, lambda: Item(ship_id=ship.id, catalog_id=item.id, owner_id=ship.owner_id, quantity=0), delta)


def adjust_planet_item(db, planet, item, delta: int):
    _lock_stack(db, "planet", planet.id, item.id)
    rows = _locked_item_rows(db, Item.planet_id == planet.id, Item.catalog_id == item.id)
    _adjust_qty(db, rows, lambda: Item(planet_id=planet.id, catalog_id=item.id, owner_id=planet.owner_id, quantity=0), delta)


def planet_balls(db, planet) -> int:
    """Return the count of this planet's own colored balls (used for mining cap checks)."""
    color = getattr(planet, "ball_color", None) or "red"
    return planet_item_qty(db, planet, find_or_create_balls_item(db, color))


def planet_all_balls(db, planet) -> int:
    """Return the total count of all colored balls on this planet (for display)."""
    return sum(
        planet_item_qty(db, planet, find_or_create_balls_item(db, c))
        for c in BALL_COLORS
    )


def adjust_planet_balls(db, planet, delta: int):
    color = getattr(planet, "ball_color", None) or "red"
    adjust_planet_item(db, planet, find_or_create_balls_item(db, color), delta)


def store_balls_to_planet(db, planet, amount: int, capacity: int) -> int:
    if capacity <= 0 or amount <= 0:
        return 0
    current = planet_balls(db, planet)
    stored = min(amount, max(0, capacity - current))
    if stored > 0:
        adjust_planet_balls(db, planet, stored)
    return stored


def pay_planet_balls(db, planet, cost: int) -> bool:
    if cost <= 0:
        return True
    red_item = find_or_create_balls_item(db, "red")
    _lock_stack(db, "planet", planet.id, red_item.id)
    rows = _locked_item_rows(db, Item.planet_id == planet.id, Item.catalog_id == red_item.id)
    if sum((row.quantity or 0) for row in rows) < cost:
        return False
    _adjust_qty(db, rows, lambda: Item(planet_id=planet.id, catalog_id=red_item.id, owner_id=planet.owner_id, quantity=0), -cost)
    return True


def pay_ship_balls(db, ship, cost: int, color: str = "red") -> bool:
    if cost <= 0:
        return True
    ball_item = find_or_create_balls_item(db, color)
    _lock_stack(db, "ship", ship.id, ball_item.id)
    rows = _locked_item_rows(db, Item.ship_id == ship.id, Item.catalog_id == ball_item.id)
    if sum((row.quantity or 0) for row in rows) < cost:
        return False
    _adjust_qty(db, rows, lambda: Item(ship_id=ship.id, catalog_id=ball_item.id, owner_id=ship.owner_id, quantity=0), -cost)
    return True


def adjust_space_item(db, node_id, item, delta: int):
    _lock_stack(db, "node", node_id, item.id)
    rows = _locked_item_rows(db, Item.node_id == node_id, Item.catalog_id == item.id)
    _adjust_qty(db, rows, lambda: Item(node_id=node_id, catalog_id=item.id, quantity=0), delta)


def relocate_instances(db, catalog, quantity, *, from_ship=None, from_planet=None,
                       to_ship=None, to_planet=None) -> None:
    """Move `quantity` units of a module catalog between locations, creating fresh
    destination rows that preserve each source row's stored_energy. Used for modules
    so per-instance state (battery charge) travels with the item instead of merging."""
    if from_ship is not None:
        rows = _locked_item_rows(db, Item.ship_id == from_ship.id, Item.catalog_id == catalog.id)
    else:
        rows = _locked_item_rows(db, Item.planet_id == from_planet.id, Item.catalog_id == catalog.id)
    owner_id = to_ship.owner_id if to_ship is not None else (to_planet.owner_id if to_planet is not None else None)
    remaining = quantity
    for row in rows:
        if remaining <= 0:
            break
        take = min(remaining, row.quantity)
        db.add(Item(
            catalog_id=catalog.id, quantity=take, stored_energy=row.stored_energy, owner_id=owner_id,
            ship_id=(to_ship.id if to_ship is not None else None),
            planet_id=(to_planet.id if to_planet is not None else None),
        ))
        row.quantity -= take
        if row.quantity <= 0:
            db.delete(row)
        remaining -= take


def loot_ship_hold(db, looter_ship, target_ship) -> list[tuple[object, int, int]]:
    loot = []
    free_hold = max(0, looter_ship.hold - used_hold(db, looter_ship))
    for row in list(_locked_item_rows(db, Item.ship_id == target_ship.id)):
        catalog = db.get(ItemCatalog, row.catalog_id)
        if catalog is None:
            continue
        loot_qty = min(row.quantity // 4, free_hold)
        if loot_qty <= 0:
            continue
        row.quantity -= loot_qty
        if row.quantity == 0:
            db.delete(row)
        adjust_ship_item(db, looter_ship, catalog, loot_qty)
        free_hold -= loot_qty
        loot.append((catalog, row.catalog_id, loot_qty))
    return loot
