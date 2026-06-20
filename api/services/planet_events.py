"""Single chokepoint for planet-ownership-change notifications.

Changing a planet's owner is a public, shared-state change: the previous and new owner, any ship present
at the node, and every connected map must learn about it. That emit logic was duplicated at each action
site (conquest, claim) and simply forgotten at others (NPC raids) — the classic "remember to publish at
every site" footgun. Route every owner change through `publish_planet_ownership` so the notification
can't be left out: call it right after `planet.owner_id` changes (and after the planet's other display
fields are set, so the payload is final).
"""
from models import Ship
from api.services.after_commit import publish_after_commit, broadcast_after_commit


def publish_planet_ownership(db, planet, prev_owner_id):
    """Emit the standard deltas after a planet's owner changed: a 'planet' delta to the previous and new
    owner (real players only — NPC ids are negative and have no client) and to every ship present at the
    node, then a `galaxy_updated` broadcast so all maps recolour. Best-effort and side-effect only; the
    owner mutation itself stays at the call site."""
    # Imported lazily: tick_service pulls in a large slice of the service layer, and this leaf is imported
    # by several of those services — a top-level import would risk a cycle.
    from api.services.tick_service import _planet_payload

    payload = _planet_payload(planet)
    notified = set()
    for pid in (prev_owner_id, planet.owner_id):
        if pid is not None and pid >= 0 and pid not in notified:
            publish_after_commit(db, pid, "planet", payload)
            notified.add(pid)
    for watcher in db.query(Ship).filter(
        Ship.current_node_id == planet.node_id,
        Ship.arrival_epoch_seconds == 0,
    ).all():
        oid = watcher.owner_id
        if oid is not None and oid >= 0 and oid not in notified:
            publish_after_commit(db, oid, "planet", payload)
            notified.add(oid)
    broadcast_after_commit(db, "galaxy_updated", {})
