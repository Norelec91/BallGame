from game.constants import BALL_COLORS
from models import Item, PlanetItem, ShipItem, SpaceDepot
from repositories.items import find_or_create_balls_item
from repositories.ships import used_hold


def ship_item_qty(db, ship, item) -> int:
    si = db.query(ShipItem).filter(ShipItem.ship_id == ship.id, ShipItem.item_id == item.id).first()
    return si.quantity if si else 0


def planet_item_qty(db, planet, item) -> int:
    pi = db.query(PlanetItem).filter(PlanetItem.planet_id == planet.id, PlanetItem.item_id == item.id).first()
    return pi.quantity if pi else 0


def _adjust_qty(db, row, make_row, delta: int):
    if row is None:
        row = make_row()
        db.add(row)
    new_qty = row.quantity + delta
    if new_qty <= 0:
        if row.quantity > 0:
            db.delete(row)
        row.quantity = 0
    else:
        row.quantity = new_qty


def adjust_ship_item(db, ship, item, delta: int):
    row = db.query(ShipItem).filter(ShipItem.ship_id == ship.id, ShipItem.item_id == item.id).first()
    _adjust_qty(db, row, lambda: ShipItem(ship_id=ship.id, item_id=item.id, quantity=0), delta)


def adjust_planet_item(db, planet, item, delta: int):
    row = db.query(PlanetItem).filter(PlanetItem.planet_id == planet.id, PlanetItem.item_id == item.id).first()
    _adjust_qty(db, row, lambda: PlanetItem(planet_id=planet.id, item_id=item.id, quantity=0), delta)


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



def space_item_qty(db, node_id, item) -> int:
    sd = db.query(SpaceDepot).filter(
        SpaceDepot.node_id == node_id,
        SpaceDepot.item_id == item.id,
    ).first()
    return sd.quantity if sd else 0


def adjust_space_item(db, node_id, item, delta: int):
    row = db.query(SpaceDepot).filter(
        SpaceDepot.node_id == node_id,
        SpaceDepot.item_id == item.id,
    ).first()
    _adjust_qty(db, row, lambda: SpaceDepot(node_id=node_id, item_id=item.id, quantity=0), delta)


def loot_ship_hold(db, looter_ship, target_ship) -> list[tuple[object, int, int]]:
    loot = []
    free_hold = max(0, looter_ship.hold - used_hold(db, looter_ship))
    for row in list(db.query(ShipItem).filter(ShipItem.ship_id == target_ship.id).all()):
        item = db.get(Item, row.item_id)
        if item is None:
            continue
        loot_qty = min(row.quantity // 4, free_hold)
        if loot_qty <= 0:
            continue
        row.quantity -= loot_qty
        if row.quantity == 0:
            db.delete(row)
        adjust_ship_item(db, looter_ship, item, loot_qty)
        free_hold -= loot_qty
        loot.append((item, row.item_id, loot_qty))
    return loot
