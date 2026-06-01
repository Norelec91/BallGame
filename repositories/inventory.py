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


def _adjust_qty(db, row, make_row, delta: int):
    if row is None:
        row = make_row()
        db.add(row)
    new_qty = (row.quantity or 0) + delta
    if new_qty <= 0:
        if (row.quantity or 0) > 0:
            db.delete(row)
        row.quantity = 0
    else:
        row.quantity = new_qty


def adjust_ship_item(db, ship, item, delta: int):
    row = db.query(Item).filter(Item.ship_id == ship.id, Item.catalog_id == item.id).first()
    _adjust_qty(db, row, lambda: Item(ship_id=ship.id, catalog_id=item.id, owner_id=ship.owner_id, quantity=0), delta)


def adjust_planet_item(db, planet, item, delta: int):
    row = db.query(Item).filter(Item.planet_id == planet.id, Item.catalog_id == item.id).first()
    _adjust_qty(db, row, lambda: Item(planet_id=planet.id, catalog_id=item.id, owner_id=planet.owner_id, quantity=0), delta)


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
    red_item = find_or_create_balls_item(db, "red")
    if planet_item_qty(db, planet, red_item) < cost:
        return False
    adjust_planet_item(db, planet, red_item, -cost)
    return True


def pay_ship_balls(db, ship, cost: int, color: str = "red") -> bool:
    ball_item = find_or_create_balls_item(db, color)
    if ship_item_qty(db, ship, ball_item) < cost:
        return False
    adjust_ship_item(db, ship, ball_item, -cost)
    return True


def adjust_space_item(db, node_id, item, delta: int):
    row = db.query(Item).filter(Item.node_id == node_id, Item.catalog_id == item.id).first()
    _adjust_qty(db, row, lambda: Item(node_id=node_id, catalog_id=item.id, quantity=0), delta)


def relocate_instances(db, catalog, quantity, *, from_ship=None, from_planet=None,
                       to_ship=None, to_planet=None) -> None:
    """Move `quantity` units of a module catalog between locations, creating fresh
    destination rows that preserve each source row's stored_energy. Used for modules
    so per-instance state (battery charge) travels with the item instead of merging."""
    if from_ship is not None:
        rows = db.query(Item).filter(Item.ship_id == from_ship.id, Item.catalog_id == catalog.id).order_by(Item.id).all()
    else:
        rows = db.query(Item).filter(Item.planet_id == from_planet.id, Item.catalog_id == catalog.id).order_by(Item.id).all()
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
    for row in list(db.query(Item).filter(Item.ship_id == target_ship.id).all()):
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
