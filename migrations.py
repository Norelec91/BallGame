"""Lightweight, forward-only schema migrations.

database.create_tables() (Base.metadata.create_all) creates MISSING tables but never alters a
table that already exists, so additive changes to an existing table — most commonly a new
column — need an explicit step. This module is that mechanism: an ordered list of small,
idempotent migrations applied on top of create_all(), with a `schema_migrations` bookkeeping
table recording which ids have run so each is applied at most once.

It is deliberately tiny — no Alembic, no autogenerate, no downgrades. PostgreSQL-only and
forward-only, and every step is written idempotently (guard with `... IF NOT EXISTS`) so a
half-applied or hand-patched database self-heals on the next run.

Adding a migration:
  - Append an entry to MIGRATIONS with a unique, monotonically-ordered id; never reorder or
    rewrite an already-applied one.
  - Keep the step idempotent so re-running is always safe.
  - New TABLES still come from models.py via create_all(); use a migration only for changes
    create_all() cannot make (e.g. ALTER TABLE on an existing table).

Migrations run automatically at startup right after create_tables() (api/main.py), and can be
applied manually with `python tools/migrate.py`.
"""
import logging
import os
import shutil
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable

from sqlalchemy import text

logger = logging.getLogger(__name__)

# Pre-migration database backups (pg_dump) live here, alongside this module so the location is
# independent of the working directory. Gitignored; pruned to the most recent _BACKUP_KEEP dumps.
_BACKUP_DIR = Path(__file__).resolve().parent / "backups"
_BACKUP_KEEP = 10

# Bookkeeping table recording which migrations have been applied (created on first run).
_SCHEMA_MIGRATIONS_DDL = text(
    "CREATE TABLE IF NOT EXISTS schema_migrations ("
    "id VARCHAR(255) PRIMARY KEY, "
    "applied_at BIGINT NOT NULL"
    ")"
)


def _m_0001_players_doronzo_planets_conquered(db) -> None:
    """Add the per-player Doronzo conquest counter to the existing players table."""
    db.execute(text(
        "ALTER TABLE players ADD COLUMN IF NOT EXISTS "
        "doronzo_planets_conquered INTEGER NOT NULL DEFAULT 0"
    ))


def _m_0002_doronzo_combat_unlocked(db) -> None:
    """Waive novice protection for the Doronzo Empire NPC: it is a hostile NPC and must never be
    shielded. Idempotent: a no-op once already set, and 0 rows if the NPC is not seeded yet (a
    fresh database seeds it as combat_unlocked=True directly)."""
    db.execute(text(
        "UPDATE players SET combat_unlocked = TRUE "
        "WHERE username = 'Impero Doronzo' AND combat_unlocked = FALSE"
    ))


def _m_0004_rename_doronzo_empire(db) -> None:
    """Rename the Doronzo Empire NPC from the old Italian username to its English name. The seeded
    username is the source of truth elsewhere (DORONZO.username is now "Doronzo Empire"), so
    this realigns an existing database. Idempotent: a fresh database is seeded with the new name
    directly and matches 0 rows; re-running after the rename also matches 0 rows."""
    db.execute(text(
        "UPDATE players SET username = 'Doronzo Empire' "
        "WHERE username = 'Impero Doronzo'"
    ))


def _m_0003_normalize_tutorial_edge_weights(db) -> None:
    """Repair tutorial-colony edges that were stored with a forced fixed travel weight instead of
    the layout distance. Such edges always have a capital as one endpoint (and the capital persists
    after the colony is released), so only capital-touching edges can be affected — no need to
    rewrite the whole graph. Idempotent: edges already at their geometric weight are left untouched,
    so a fresh database updates 0 rows."""
    from game.galaxy_layout import edge_weight, node_positions

    capital_nodes = [r[0] for r in db.execute(
        text("SELECT node_id FROM planets WHERE is_capital = TRUE")
    ).all()]
    if not capital_nodes:
        return

    edges = db.execute(
        text("SELECT node_a_id, node_b_id, weight FROM node_connections "
             "WHERE node_a_id = ANY(:caps) OR node_b_id = ANY(:caps)"),
        {"caps": capital_nodes},
    ).all()
    if not edges:
        return

    node_ids = {nid for a, b, _ in edges for nid in (a, b)}
    pos = node_positions(node_ids)

    updated = 0
    for a, b, weight in edges:
        target = edge_weight(pos[a], pos[b], a, b)
        if target != weight:
            db.execute(
                text("UPDATE node_connections SET weight = :w "
                     "WHERE node_a_id = :a AND node_b_id = :b"),
                {"w": target, "a": a, "b": b},
            )
            updated += 1
    logger.info("Migration 0003: normalized %d capital-edge weight(s) to layout geometry", updated)


def _m_0005_backfill_ship_hold_capacity(db) -> None:
    """Backfill existing ships to the doubled cargo formula (10000 * level * 2). New ships and
    upgrades already use it (auth_service.create / game.economy.apply_ship_upgrade), so this
    realigns ships created before the change. Idempotent: ships already at the target capacity are
    left untouched, so a fresh database and re-runs update 0 rows."""
    db.execute(text(
        "UPDATE ships SET hold = level * 20000 WHERE hold <> level * 20000"
    ))


def _m_0006_name_doronzo_planets(db) -> None:
    """Give every Doronzo Empire planet a fixed progressive name (DORONZO-1, DORONZO-2, ...),
    ordered by node id, so the NPC core planets are named consistently with the seeder. Two-phase
    to avoid transient collisions on the partial unique index space_nodes(name) WHERE name <> '':
    first blank the Doronzo node names (dropping them out of the index), then assign the numbered
    names. No-op when the NPC or its planets are absent (a fresh database is seeded with these names
    directly), and stable on re-run."""
    db.execute(text(
        "UPDATE space_nodes AS sn SET name = '' "
        "FROM planets p JOIN players pl ON pl.id = p.owner_id "
        "WHERE sn.id = p.node_id AND pl.username = 'Doronzo Empire' AND sn.name <> ''"
    ))
    db.execute(text(
        "UPDATE space_nodes AS sn SET name = 'DORONZO-' || t.rn::text "
        "FROM ("
        "  SELECT p.node_id AS node_id, "
        "         ROW_NUMBER() OVER (ORDER BY p.node_id) AS rn "
        "  FROM planets p JOIN players pl ON pl.id = p.owner_id "
        "  WHERE pl.username = 'Doronzo Empire'"
        ") t "
        "WHERE sn.id = t.node_id"
    ))


def _m_0007_name_owned_unnamed_planets(db) -> None:
    """Give every player-owned planet that has a blank node name a generated unique name. Owned
    planets should always be named (claim requires a name and rename cannot blank it), but legacy
    rows predating those checks can be blank; this backfills them so no occupied planet is nameless.
    The Doronzo NPC is excluded (its planets are named by 0006). Names are assigned as
    'Lost Colony <n>', skipping any name already in use so the partial unique index over
    space_nodes(name) WHERE name <> '' is never violated. Idempotent: only blank owned nodes are
    selected, so a fresh database and re-runs touch 0 rows."""
    rows = db.execute(text(
        "SELECT sn.id FROM space_nodes sn "
        "JOIN planets p ON p.node_id = sn.id "
        "JOIN players pl ON pl.id = p.owner_id "
        "WHERE sn.name = '' AND pl.username <> 'Doronzo Empire' "
        "ORDER BY sn.id"
    )).all()
    if not rows:
        return
    taken = {n for (n,) in db.execute(
        text("SELECT name FROM space_nodes WHERE name <> ''")
    ).all()}
    counter = 0
    for (node_id,) in rows:
        while True:
            counter += 1
            candidate = f"Lost Colony {counter}"
            if candidate not in taken and len(candidate) <= 32:
                break
        taken.add(candidate)
        db.execute(
            text("UPDATE space_nodes SET name = :n WHERE id = :id"),
            {"n": candidate, "id": node_id},
        )
    logger.info("Migration 0007: named %d previously-unnamed owned planet(s)", len(rows))


def _m_0008_drop_dead_ship_columns(db) -> None:
    """Drop the vestigial ships.last_regen_check / last_move_check columns: dead snapshots left by a
    removed feature (HP never passively regenerates, and travel is tracked by the movement epochs),
    read or written by no current code. Idempotent via IF EXISTS, and a no-op on a fresh database
    whose models.py no longer defines them."""
    db.execute(text("ALTER TABLE ships DROP COLUMN IF EXISTS last_regen_check"))
    db.execute(text("ALTER TABLE ships DROP COLUMN IF EXISTS last_move_check"))


def _m_0009_raise_basic_engine_bonus(db) -> None:
    """Raise the shared 'Basic Engine' base module to BASIC_ENGINE_BONUS, so the starter ship begins
    at that engine speed and the first voyage to the tutorial colony fits in a few minutes without an
    upgrade. The row is shared by every ship still on the base engine, so this also raises those
    ships' speed. Idempotent: rows already at the target are left untouched, so a fresh database
    (where the row is created at the target by get_or_create_base_item, or not yet created) updates 0
    rows."""
    from game.constants import BASIC_ENGINE_BONUS
    db.execute(
        text("UPDATE item_catalog SET bonus = :b WHERE name = 'Basic Engine' AND bonus <> :b"),
        {"b": BASIC_ENGINE_BONUS},
    )


def _m_0010_ship_overvolt_toggles(db) -> None:
    """Add the six live per-module overvolt toggles to the existing ships table (weapon, shields,
    sensors, cloaking, engine, terraform). Each boosts its module's output for extra energy drain;
    default off. Idempotent via ADD COLUMN IF NOT EXISTS, and a no-op on a fresh database whose
    models.py already defines them. Slot names are a fixed literal set, not user input."""
    for slot in ("weapon", "shields", "sensors", "cloaking", "engine", "terraform"):
        db.execute(text(
            f"ALTER TABLE ships ADD COLUMN IF NOT EXISTS overvolt_{slot} "
            "BOOLEAN NOT NULL DEFAULT FALSE"
        ))


def _m_0011_planets_doronzo_defender_died_at(db) -> None:
    """Add planets.doronzo_defender_died_at (BIGINT, nullable): the time a planet's Doronzo defender
    ship was destroyed, so the tick re-seeds a fresh one after the respawn cooldown. NULL = no
    respawn pending. Idempotent via ADD COLUMN IF NOT EXISTS, and a no-op on a fresh database whose
    models.py already defines the column."""
    db.execute(text("ALTER TABLE planets ADD COLUMN IF NOT EXISTS doronzo_defender_died_at BIGINT"))


def _m_0012_weaken_doronzo_sensors_cloaking(db) -> None:
    """Lower the shared 'Doronzo Sensors' and 'Doronzo Cloaking' defender modules to bonus 1 (they
    were seeded at MAX_MODULE_BONUS), so existing Sentinels become easy to detect and cannot
    out-scout or ambush a player. The modules are shared catalog rows, so this re-stats every
    defender at once. Idempotent; a no-op on a fresh database where they are already at bonus 1."""
    db.execute(text(
        "UPDATE item_catalog SET bonus = 1 "
        "WHERE type = 'module' AND name IN ('Doronzo Sensors', 'Doronzo Cloaking')"
    ))


def _m_0013_raise_doronzo_combat_modules(db) -> None:
    """Raise the shared Doronzo defender combat modules (weapon, shields, engine, terraform,
    generator, battery) to DORONZO_DEFENDER_COMBAT_BONUS — one notch above the player-craftable
    MAX_MODULE_BONUS — so existing Sentinels out-gun any player loadout. Shared catalog rows, so this
    re-stats every defender at once; sensors and cloaking (bonus 1) are left untouched. Idempotent;
    a no-op on a fresh database where they are already at that bonus."""
    from game.constants import DEFAULT_NPC_DEFENDER_COMBAT_BONUS
    db.execute(
        text(
            "UPDATE item_catalog SET bonus = :bonus "
            "WHERE type = 'module' AND name IN "
            "('Doronzo Weapon', 'Doronzo Shields', 'Doronzo Engine', 'Doronzo Terraformer', "
            "'Doronzo Generator', 'Doronzo Battery')"
        ),
        {"bonus": DEFAULT_NPC_DEFENDER_COMBAT_BONUS},
    )


def _m_0015_restat_doronzo_sensors_cloaking(db) -> None:
    """Re-stat the shared Doronzo defender scouting modules: 'Doronzo Sensors' to bonus 7 (some
    watch) and 'Doronzo Cloaking' to bonus 0 (fully uncloaked, always easy to detect). They were
    previously both bonus 1 (migration 0012). Shared catalog rows, so this re-stats every Sentinel
    at once. Idempotent; a no-op on a fresh database where they are already at these bonuses."""
    db.execute(text("UPDATE item_catalog SET bonus = 7 WHERE name = 'Doronzo Sensors' AND bonus <> 7"))
    db.execute(text("UPDATE item_catalog SET bonus = 0 WHERE name = 'Doronzo Cloaking' AND bonus <> 0"))


def _m_0016_remove_doronzo_cloaking(db) -> None:
    """Strip the cloaking slot from every Doronzo Sentinel: defenders no longer mount a cloaking
    module at all (cloaking_id NULL), so they are permanently uncloaked. First null the slot on any
    existing Sentinel pointing at the shared 'Doronzo Cloaking' catalog row, then drop that now-unused
    row so a migrated database matches a fresh one (which never creates it). The ships.cloaking_id FK
    is ON DELETE SET NULL, so the explicit UPDATE is belt-and-suspenders. Idempotent; a no-op once the
    row is gone (the seeder no longer recreates it)."""
    db.execute(text(
        "UPDATE ships SET cloaking_id = NULL "
        "WHERE cloaking_id IN (SELECT id FROM item_catalog WHERE name = 'Doronzo Cloaking')"
    ))
    db.execute(text("DELETE FROM item_catalog WHERE name = 'Doronzo Cloaking'"))


def _m_0014_default_ship_stance_defensive(db) -> None:
    """Retire the 'neutral' combat stance: it no longer exists as a player-selectable stance, and
    'defensive' is the new default. Convert every ship still on the old default to 'defensive' and
    move the column default forward so future inserts that omit a stance land on 'defensive'.
    Idempotent: rows already off 'neutral' are left untouched (a fresh database is created with the
    new default and matches 0 rows), and SET DEFAULT is a stable no-op on re-run."""
    db.execute(text("UPDATE ships SET stance = 'defensive' WHERE stance = 'neutral'"))
    db.execute(text("ALTER TABLE ships ALTER COLUMN stance SET DEFAULT 'defensive'"))


def _m_0017_game_state_last_doronzo_offensive_at(db) -> None:
    """Add game_state.last_doronzo_offensive_at (BIGINT, nullable): when the hourly Doronzo offensive
    last ran, so the tick schedules the next raid across restarts. Idempotent via ADD COLUMN IF NOT
    EXISTS; a no-op on a fresh database whose models.py already defines it."""
    db.execute(text("ALTER TABLE game_state ADD COLUMN IF NOT EXISTS last_doronzo_offensive_at BIGINT"))


def _m_0018_doronzo_negative_npc_id(db) -> None:
    """Move NPC players into the negative id space so they are clearly separated from real players
    (who keep their positive autoincrement ids): the Doronzo Empire becomes id -1. No foreign key
    has ON UPDATE CASCADE, so the re-key is done insert-repoint-delete — create the -1 row under a
    temporary username (the unique-username constraint must hold while both rows exist), re-point
    every child reference from the old id to -1, drop the old row, then give -1 the real username.
    The whole step runs in the migration's single transaction, so it is atomic. Idempotent: a no-op
    once the empire is already negative, or not seeded yet (a fresh database creates it at -1
    directly via ensure_npc_players), or if -1 is already taken (left for manual repair)."""
    old_id = db.execute(
        text("SELECT id FROM players WHERE username = 'Doronzo Empire' AND id > 0")
    ).scalar()
    if old_id is None:
        return
    if db.execute(text("SELECT 1 FROM players WHERE id = -1")).scalar() is not None:
        return
    db.execute(text(
        "INSERT INTO players (id, username, is_owner, is_admin, combat_unlocked) "
        "VALUES (-1, 'Doronzo Empire (migrating)', FALSE, FALSE, TRUE)"
    ))
    # Re-point every column that references players.id (see models.py) from the old id to -1.
    for stmt in (
        "UPDATE planets SET owner_id = -1 WHERE owner_id = :old",
        "UPDATE planets SET tutorial_owner_id = -1 WHERE tutorial_owner_id = :old",
        "UPDATE ships SET owner_id = -1 WHERE owner_id = :old",
        "UPDATE item_catalog SET owner_id = -1 WHERE owner_id = :old",
        "UPDATE items SET owner_id = -1 WHERE owner_id = :old",
        "UPDATE notifications SET player_id = -1 WHERE player_id = :old",
        "UPDATE events SET player_id = -1 WHERE player_id = :old",
        "UPDATE direct_messages SET sender_id = -1 WHERE sender_id = :old",
        "UPDATE direct_messages SET recipient_id = -1 WHERE recipient_id = :old",
        "UPDATE fcm_tokens SET player_id = -1 WHERE player_id = :old",
        "UPDATE game_state SET last_doronzo_conqueror_id = -1 WHERE last_doronzo_conqueror_id = :old",
    ):
        db.execute(text(stmt), {"old": old_id})
    db.execute(text("DELETE FROM players WHERE id = :old"), {"old": old_id})
    db.execute(text("UPDATE players SET username = 'Doronzo Empire' WHERE id = -1"))


# Every (table, constraint, column, on-delete) that references players.id, mirroring models.py.
# Used by the id-shift migration to drop and recreate the player foreign keys around the shift.
_PLAYER_FKS: tuple[tuple[str, str, str, str], ...] = (
    ("planets", "fk_planets_owner", "owner_id", "SET NULL"),
    ("planets", "fk_planets_tutorial_owner", "tutorial_owner_id", "CASCADE"),
    ("game_state", "fk_game_state_last_doronzo_conqueror", "last_doronzo_conqueror_id", "SET NULL"),
    ("ships", "fk_ships_owner", "owner_id", "CASCADE"),
    ("item_catalog", "fk_items_owner", "owner_id", "SET NULL"),
    ("items", "fk_items_player", "owner_id", "SET NULL"),
    ("notifications", "fk_notifications_player", "player_id", "CASCADE"),
    ("events", "fk_events_player", "player_id", "CASCADE"),
    ("direct_messages", "fk_dm_sender", "sender_id", "CASCADE"),
    ("direct_messages", "fk_dm_recipient", "recipient_id", "CASCADE"),
    ("fcm_tokens", "fk_fcm_tokens_player", "player_id", "CASCADE"),
)


def _m_0020_shift_positive_player_ids(db) -> None:
    """Shift every real (positive-id) player down by one so the smallest player id becomes 1, closing
    the leading gap left when the Doronzo NPC vacated id 1 for -1 (migration 0018).

    PRE-CHECK: a no-op when the smallest player id is already 1 (nothing to close) or there are no
    players. It only shifts when the smallest id is >= 2, so it never pushes a player onto id 0
    (which is falsy and would break the many `if owner_id:` / `if player_id:` checks in the code).

    A plain `UPDATE players SET id = id - 1` is unsafe: the PK constraint is immediate and Postgres
    updates rows in an unspecified order, so decrementing a contiguous block transiently collides
    (e.g. setting a row to 13 while 13 still exists). Instead shift in two non-overlapping passes
    through a temporary range above every existing id: first id += offset, then id -= offset + 1.
    Source and target ranges never overlap in either pass, so no intermediate state violates the PK.
    No player FK has ON UPDATE CASCADE and the constraints are not deferrable, so the FKs are dropped
    around the shift and recreated exactly as models.py defines them; finally the id sequence is
    realigned. Runs in the migration's single transaction, so it is atomic.

    NOTE: player ids are the JWT subject (auth_service), so this invalidates the id->session mapping
    of every active token — JWT_SECRET_KEY MUST be rotated (forcing re-login) alongside this run, or
    logged-in users would be authenticated as the wrong account."""
    min_id = db.execute(text("SELECT MIN(id) FROM players WHERE id > 0")).scalar()
    if min_id is None or min_id == 1:
        return
    max_id = db.execute(text("SELECT MAX(id) FROM players WHERE id > 0")).scalar()
    offset = int(max_id) + 1   # temp range strictly above every existing id and the final range
    back = offset + 1          # net effect of the two passes is id - 1

    # 1. Drop every foreign key that references players.id.
    for table, name, _col, _ondelete in _PLAYER_FKS:
        db.execute(text(f"ALTER TABLE {table} DROP CONSTRAINT IF EXISTS {name}"))

    # 2. Pass one: lift the players row and every referencing column into the temp range (+offset),
    #    positives only (NPC negative refs and NULLs untouched).
    db.execute(text("UPDATE players SET id = id + :off WHERE id > 0"), {"off": offset})
    for table, _name, col, _ondelete in _PLAYER_FKS:
        db.execute(text(f"UPDATE {table} SET {col} = {col} + :off WHERE {col} > 0"), {"off": offset})

    # 3. Pass two: drop them from the temp range to the final ids (-offset-1 == original - 1).
    db.execute(text("UPDATE players SET id = id - :back WHERE id > :off"), {"back": back, "off": offset})
    for table, _name, col, _ondelete in _PLAYER_FKS:
        db.execute(text(f"UPDATE {table} SET {col} = {col} - :back WHERE {col} > :off"),
                   {"back": back, "off": offset})

    # 4. Recreate the foreign keys exactly as models.py defines them (same names and ON DELETE).
    for table, name, col, ondelete in _PLAYER_FKS:
        db.execute(text(
            f"ALTER TABLE {table} ADD CONSTRAINT {name} "
            f"FOREIGN KEY ({col}) REFERENCES players (id) ON DELETE {ondelete}"
        ))

    # 5. Realign the id sequence to the shifted rows so the next player follows on contiguously.
    db.execute(text(
        "DO $$\n"
        "DECLARE\n"
        "  seq text := pg_get_serial_sequence('players', 'id');\n"
        "  maxid bigint;\n"
        "BEGIN\n"
        "  SELECT MAX(id) INTO maxid FROM players WHERE id > 0;\n"
        "  IF seq IS NOT NULL AND maxid IS NOT NULL THEN\n"
        "    PERFORM setval(seq, maxid, true);\n"
        "  END IF;\n"
        "END $$"
    ))


def _m_0021_rename_doronzo_ships_by_node(db) -> None:
    """Backfill every Doronzo ship to the node-based name convention 'Doronzo Sentinel #<node_id>',
    where node_id is the node it is bound to (its destination while traveling, else its current
    node) — matching what the runtime now maintains (the seeder and the rename-on-dispatch). This
    normalizes legacy 'DORONZO-<n> Sentinel' defenders and any stale raider name left from before
    the dispatch rename existed.

    ships.name is UNIQUE, so renaming in place can transiently collide (a ship's new name may equal
    another's current one). Do it in two passes: first park every Doronzo ship on a unique temporary
    name, then assign the finals. Final names are de-duplicated by appending the ship id in the rare
    case two ships are bound to the same node, so the UNIQUE constraint always holds. Idempotent:
    deterministic by ship id, so re-running lands on the same names."""
    npc = db.execute(text("SELECT id FROM players WHERE username = 'Doronzo Empire'")).scalar()
    if npc is None:
        return
    ships = db.execute(text(
        "SELECT id, current_node_id, destination_node_id, arrival_epoch_seconds "
        "FROM ships WHERE owner_id = :npc ORDER BY id"
    ), {"npc": npc}).all()
    if not ships:
        return
    # Names held by every other (non-Doronzo) ship: the Doronzo names are all about to be reassigned.
    used = {
        r[0] for r in db.execute(
            text("SELECT name FROM ships WHERE owner_id <> :npc"), {"npc": npc}
        ).all()
    }
    finals: dict[int, str] = {}
    for sid, cur, dest, arr in ships:
        node = dest if (arr and dest is not None) else cur
        base = f"Doronzo Sentinel #{node}" if node is not None else f"Doronzo Sentinel #s{sid}"
        name = base[:32]
        if name in used:  # two ships bound to one node: keep the constraint with a ship-id suffix
            suffix = f" #{sid}"
            name = base[:32 - len(suffix)] + suffix
            bump = 0
            while name in used:
                bump += 1
                suffix = f" #{sid}.{bump}"
                name = base[:32 - len(suffix)] + suffix
        used.add(name)
        finals[sid] = name
    # Pass 1: park every Doronzo ship on a unique temporary name so pass 2 cannot collide mid-rename.
    for row in ships:
        db.execute(text("UPDATE ships SET name = :n WHERE id = :id"),
                   {"n": f"~dzmig~{row[0]}", "id": row[0]})
    # Pass 2: assign the final node-based names.
    for sid, name in finals.items():
        db.execute(text("UPDATE ships SET name = :n WHERE id = :id"), {"n": name, "id": sid})


def _m_0022_doronzo_ships_level_7(db) -> None:
    """Raise existing Doronzo ships from the old level-6 build to DORONZO_DEFENDER_LEVEL (7), one
    above the player ceiling, rescaling hull/hold/HP with the same formula apply_ship_upgrade uses
    (hull = 1000*level, hold = 20000*level, HP in proportion to the new hull). New defenders are
    already built at level 7 by the seeder; this lifts the ones seeded before the change. Idempotent:
    only touches Doronzo ships below level 7."""
    db.execute(text(
        "UPDATE ships SET "
        "hp = GREATEST(1, round(hp * 7000.0 / hull)::bigint), "
        "hull = 7000, hold = 140000, level = 7 "
        "WHERE owner_id IN (SELECT id FROM players WHERE username = 'Doronzo Empire') "
        "AND level < 7"
    ))


def _m_0023_name_doronzo_planets_by_node(db) -> None:
    """Re-key Doronzo core planet names from the old progressive 'DORONZO-<n>' (assigned by 0006 as a
    ROW_NUMBER over node id) to the node-based 'DORONZO-<node_id>', so the name is a pure function of
    the node id — matching the seeder/seed_npc_player convention and the defender ship names
    ('Doronzo Sentinel #<node_id>'). Only names already in the reserved DORONZO-<n> namespace are
    touched: worlds Doronzo conquered from players keep their own names, and blank ones stay blank.

    space_nodes(name) has a partial UNIQUE index WHERE name <> '', so renaming in place can transiently
    collide (one node's target equals another's current name). Two passes: first park each affected
    node on a unique temporary marker '~dzmig~<node_id>', then assign the final 'DORONZO-<node_id>'.
    Idempotent: names already at their target are excluded, so a fresh database and re-runs touch 0
    rows; a leftover marker from an interrupted run is still finalized by pass 2."""
    # Pass 1: park affected Doronzo core planets on a unique, non-empty temporary marker.
    db.execute(text(
        "UPDATE space_nodes AS sn SET name = '~dzmig~' || sn.id::text "
        "FROM planets p JOIN players pl ON pl.id = p.owner_id "
        "WHERE sn.id = p.node_id AND pl.username = 'Doronzo Empire' "
        "AND sn.name ~ '^DORONZO-[0-9]+$' AND sn.name <> ('DORONZO-' || sn.id::text)"
    ))
    # Pass 2: assign the final node-based names to the parked nodes.
    db.execute(text(
        "UPDATE space_nodes AS sn SET name = 'DORONZO-' || sn.id::text "
        "FROM planets p JOIN players pl ON pl.id = p.owner_id "
        "WHERE sn.id = p.node_id AND pl.username = 'Doronzo Empire' "
        "AND sn.name ~ '^~dzmig~[0-9]+$'"
    ))


def _m_0024_rename_faction_state_to_npc_player_state(db) -> None:
    """Rename faction_state -> npc_player_state (and its faction_key PK column -> npc_player_key) to
    match the Faction -> NPCPlayer rename. Startup runs create_all() BEFORE migrations, so on an
    existing database create_all has already created an empty npc_player_state from the renamed
    model; this drops that empty stand-in and renames the real (data-bearing) faction_state in its
    place. The table only holds per-NPC offensive timers, so even an empty result is harmless — the
    next tick just re-stamps them. Guarded on the legacy table existing, so it is a no-op on a fresh
    database (where faction_state never existed) and on re-runs. Idempotent."""
    db.execute(text(
        "DO $$ BEGIN "
        "IF EXISTS (SELECT 1 FROM information_schema.tables "
        "WHERE table_schema = current_schema() AND table_name = 'faction_state') THEN "
        "  DROP TABLE IF EXISTS npc_player_state; "
        "  ALTER TABLE faction_state RENAME TO npc_player_state; "
        "  ALTER TABLE npc_player_state RENAME COLUMN faction_key TO npc_player_key; "
        "END IF; "
        "END $$;"
    ))


def _m_0025_drop_game_state_last_doronzo_offensive_at(db) -> None:
    """Drop the dead game_state.last_doronzo_offensive_at column. The hourly offensive cadence moved
    to npc_player_state.last_offensive_at (per-NPC), so nothing reads or writes this column anymore.
    Idempotent (IF EXISTS); a no-op on a fresh database where the column was never created."""
    db.execute(text("ALTER TABLE game_state DROP COLUMN IF EXISTS last_doronzo_offensive_at"))


def _m_0026_rename_theconquister_ships_by_node(db) -> None:
    """Rename every TheConquister ship from the legacy 'TheConquister  #<node>' rendering (its empty
    defender_suffix produced a double space before the '#') to the new 'TheConquister<node_id>'
    convention the runtime now maintains (game/npc_players.py: THECONQUISTER.defender_name_template
    '{prefix}{node}'). Only TheConquister adopts the new format; Doronzo and Kio defenders keep the
    historical '<prefix> <suffix> #<node>'.

    ships.name is UNIQUE, so renaming in place can transiently collide. Two passes like 0021: park
    each matching ship on a unique temporary name, then assign the finals. Final names are de-duped
    against the names other ships already hold (a ship-id-based suffix in the rare clash) so the
    UNIQUE constraint always holds. Idempotent: only legacy 'TheConquister  #<node>' names are
    matched, so a fresh database and re-runs touch 0 rows."""
    npc = db.execute(text("SELECT id FROM players WHERE username = 'TheConquister'")).scalar()
    if npc is None:
        return
    ships = db.execute(text(
        "SELECT id, name FROM ships "
        "WHERE owner_id = :npc AND name ~ '^TheConquister  #[0-9]+$' ORDER BY id"
    ), {"npc": npc}).all()
    if not ships:
        return
    migrating = [sid for sid, _ in ships]
    # Names held by every ship that is not being migrated; the migrating ones are all reassigned.
    used = {
        r[0] for r in db.execute(
            text("SELECT name FROM ships WHERE id <> ALL(:ids)"), {"ids": migrating}
        ).all()
    }
    finals: dict[int, str] = {}
    for sid, name in ships:
        node = name.split("#", 1)[1]  # the legacy pattern guarantees a trailing '#<digits>'
        base = f"TheConquister{node}"[:32]
        final = base
        bump = 0
        while final in used:  # extremely rare: keep the UNIQUE constraint with a numeric suffix
            bump += 1
            suffix = f"-{bump}"
            final = base[:32 - len(suffix)] + suffix
        used.add(final)
        finals[sid] = final
    # Pass 1: park every matching ship on a unique temporary name so pass 2 cannot collide mid-rename.
    for sid in migrating:
        db.execute(text("UPDATE ships SET name = :n WHERE id = :id"),
                   {"n": f"~tcmig~{sid}", "id": sid})
    # Pass 2: assign the final node-based names.
    for sid, name in finals.items():
        db.execute(text("UPDATE ships SET name = :n WHERE id = :id"), {"n": name, "id": sid})


def _m_0027_name_npc_owned_unnamed_planets(db) -> None:
    """Give every NPC-owned planet with a blank node name its NPC reserved core name
    ('<planet_prefix>-<node_id>'), so a world an NPC holds (most often one it conquered) never reads as
    a bare 'node #<id>'. Worlds taken from a player keep their existing (non-blank) name. The name
    embeds the node id, so each is globally unique, lands in the NPC's reserved namespace, and matches
    the seeder/runtime convention; only blank rows are touched and no two target the same name, so
    there is no transient collision on the partial unique space_nodes(name) index WHERE name <> ''.
    Iterates the NPC registry (negative ids), so it covers Doronzo, TheConquister, Kio and any future
    NPC. Idempotent: only blank owned nodes are selected, so a fresh database and re-runs touch 0
    rows."""
    from game.npc_players import NPC_PLAYERS

    total = 0
    for npc in NPC_PLAYERS:
        result = db.execute(text(
            "UPDATE space_nodes AS sn SET name = :prefix || '-' || sn.id::text "
            "FROM planets p "
            "WHERE sn.id = p.node_id AND p.owner_id = :npc_id AND sn.name = ''"
        ), {"prefix": npc.planet_prefix, "npc_id": npc.npc_id})
        total += result.rowcount or 0
    logger.info("Migration 0027: named %d previously-unnamed NPC-owned planet(s)", total)


def _m_0028_players_color_index(db) -> None:
    """Add players.color_index (INTEGER, nullable): a 1-based index into the player color palette
    (game.constants.PLAYER_COLORS) chosen by the player in their profile. NULL means use the default
    id-rotation color. Idempotent via ADD COLUMN IF NOT EXISTS, and a no-op on a fresh database whose
    models.py already defines the column."""
    db.execute(text("ALTER TABLE players ADD COLUMN IF NOT EXISTS color_index INTEGER"))


def _m_0029_trim_npc_planets_to_ten(db) -> None:
    """Trim every NPC empire (owner_id < 0) down to 10 planets: keep its capital (if any) plus the
    9 highest-level worlds (tie-break: node id), and delete the rest. Items on
    a deleted planet cascade away (fk_items_in_planet ON DELETE CASCADE); its parked NPC garrison
    ship is removed explicitly (the node persists, so the ship would otherwise orbit an ownerless
    node). Idempotent: once an NPC has <= 10 planets the selection is empty, so a no-op on re-run
    and on a fresh database with no NPC planets."""
    rows = db.execute(text(
        "SELECT id, node_id FROM ("
        "  SELECT id, node_id, ROW_NUMBER() OVER ("
        "    PARTITION BY owner_id "
        "    ORDER BY is_capital DESC, level DESC, node_id ASC"
        "  ) AS rn FROM planets WHERE owner_id < 0"
        ") ranked WHERE rn > 10"
    )).all()
    if not rows:
        return
    planet_ids = [r[0] for r in rows]
    node_ids = [r[1] for r in rows]
    # Remove the orphaned NPC garrison ships parked at the planets we are about to delete.
    db.execute(
        text("DELETE FROM ships WHERE owner_id < 0 AND current_node_id = ANY(:nodes)"),
        {"nodes": node_ids},
    )
    db.execute(text("DELETE FROM planets WHERE id = ANY(:ids)"), {"ids": planet_ids})


def _m_0030_reseed_emptied_planet_nodes(db) -> None:
    """Repair the side effect of 0029: deleting NPC planet rows left their space_nodes (type
    'planet') with no planet behind them, which the map hides as bare planet-type nodes. Re-seed
    each such orphaned node as an unclaimed neutral planet (owner_id NULL), reusing
    galaxy_generation.seed_neutral_planet so the worlds match freshly minted ones. The node's
    leftover NPC core name (e.g. 'DORONZO-123') is blanked first so the world reads as a fresh
    neutral planet and is not held back by the reserved-name guard. The nodes already exist and
    are wired into the graph, so no node allocation/wiring is needed. Idempotent: once every
    planet-type node has a planet the selection is empty (a no-op on re-run and on a fresh
    database)."""
    from game.galaxy_generation import seed_neutral_planet
    from models import SpaceNode

    node_ids = [r[0] for r in db.execute(text(
        "SELECT id FROM space_nodes WHERE type = 'planet' "
        "AND id NOT IN (SELECT node_id FROM planets)"
    )).all()]
    for node_id in node_ids:
        node = db.get(SpaceNode, node_id)
        if node is None:
            continue
        node.name = ""  # drop the leftover NPC core name; fresh neutral worlds are unnamed
        seed_neutral_planet(db, node)


def _m_0031_drop_planet_extra_hues(db) -> None:
    """Drop the secondary planet palette columns planets.hue2 / planets.hue3. The planet viewer now
    derives the land and atmosphere hues as fixed transforms of the single `hue`, so the extra stored
    hues are unused. Idempotent via IF EXISTS; a no-op on a fresh database whose models.py no longer
    defines them."""
    db.execute(text("ALTER TABLE planets DROP COLUMN IF EXISTS hue2"))
    db.execute(text("ALTER TABLE planets DROP COLUMN IF EXISTS hue3"))


def _m_0034_space_node_xy_index(db) -> None:
    """Index space_nodes(x, y) so the collision-free new-node placement (_place_new_node) can find a
    candidate's spatial neighbours with a cheap range scan instead of a full-table read per minted node.
    Idempotent via IF NOT EXISTS; matches the ix_space_nodes_xy index in models.py."""
    db.execute(text("CREATE INDEX IF NOT EXISTS ix_space_nodes_xy ON space_nodes (x, y)"))


def _m_0033_space_node_positions(db) -> None:
    """Add space_nodes.x / space_nodes.y (stored map position). The layout was a pure function of the
    node id (spiral-arm disk) computed on the client; positions are now persisted so they can be relaxed
    to a guaranteed minimum separation (no overlapping globes). Nullable: NULL falls back to the formula
    (load_node_positions), and tools/relax_positions.py populates them. Idempotent via IF NOT EXISTS; a
    no-op on a fresh DB whose create_all() already made the columns."""
    db.execute(text("ALTER TABLE space_nodes ADD COLUMN IF NOT EXISTS x DOUBLE PRECISION"))
    db.execute(text("ALTER TABLE space_nodes ADD COLUMN IF NOT EXISTS y DOUBLE PRECISION"))


def _m_0032_release_tutorial_colonies(db) -> None:
    """Release every reserved onboarding/tutorial colony back to a plain neutral planet now that the
    onboarding system is gone: clear planets.tutorial_owner_id so the colonies become publicly
    visible like any other unclaimed planet. This only blanks the reservation; 0059 later drops the
    column, so the UPDATE runs only while it still exists (a no-op on a fresh database). Idempotent:
    the WHERE filter makes a re-run a no-op."""
    db.execute(text(
        "DO $$ BEGIN "
        "IF EXISTS (SELECT 1 FROM information_schema.columns "
        "WHERE table_name = 'planets' AND column_name = 'tutorial_owner_id') THEN "
        "UPDATE planets SET tutorial_owner_id = NULL WHERE tutorial_owner_id IS NOT NULL; "
        "END IF; END $$"
    ))


def _m_0035_reposition_galaxy(db) -> None:
    """Re-lay-out the WHOLE galaxy onto the current placement and rebuild every edge, in place. Needed
    when the layout formula changed (the old 2-arm sqrt-spiral with no stored positions -> the 4-arm
    log-spiral with stored, collision-free x/y): the existing edges were wired for the OLD positions, so
    once 0033 adds x/y the map is inconsistent until repositioned + rewired — this does both atomically.
    Preserves every node id / planet / ownership; snaps in-flight ships (their routes reference dropped
    edges). HEAVY: at scale it runs for MINUTES at startup (one bbox query per node + a full rewire) —
    rehearse on a copy of the database first. On a fresh create_all() DB the galaxy isn't seeded yet when
    migrations run, so this is a no-op there; it does the work only on an existing (deployed) galaxy."""
    from game.galaxy_generation import (
        apply_galaxy_edges, build_galaxy_edges, galaxy_graph_connected, reposition_all_nodes,
    )
    reposition_all_nodes(db)
    node_ids = [r[0] for r in db.execute(text("SELECT id FROM space_nodes")).fetchall()]
    if not node_ids:
        return
    edges = build_galaxy_edges(db, node_ids)
    if not galaxy_graph_connected(set(node_ids), edges):
        raise RuntimeError("0035_reposition_galaxy: rebuilt graph is not fully connected — aborting")
    apply_galaxy_edges(db, edges)


def _m_0036_compact_by_ownership(db) -> None:
    """Re-pack players by ownership: human players to the galaxy centre, NPCs out at the arm
    extremes (rim), neutral planets filling the middle. This PERMUTES the existing collision-free
    positions across nodes — the set of x/y stays identical, only which node sits where changes — so
    the guaranteed minimum separation is preserved. Each node keeps its id / planet / ship / name /
    items; only its x/y are reassigned. Then the edges are rebuilt to follow the new positions and
    in-flight ships are snapped (their routes referenced the old edges).

    Tiers, ordered centre -> rim: owner_id > 0 (human) -> owner_id IS NULL (neutral) -> owner_id < 0
    (NPC). Positions are ordered by distance from the galaxy centroid; nodes by (tier, id); the two
    are zipped so the innermost positions go to humans and the outermost to NPCs.

    Caveat: this is a one-time snapshot — players who register AFTER it spawn at the growing frontier
    (rim) like any new node, so the centre is not kept compact going forward. No-op on a fresh
    (unseeded) DB. HEAVY at scale (a full rewire); rehearse on a copy of the database first."""
    from game.galaxy_generation import (
        apply_galaxy_edges, build_galaxy_edges, galaxy_graph_connected,
    )
    from models import SpaceNode

    rows = db.execute(text(
        "SELECT sn.id, sn.x, sn.y, p.owner_id "
        "FROM space_nodes sn LEFT JOIN planets p ON p.node_id = sn.id "
        "WHERE sn.x IS NOT NULL AND sn.y IS NOT NULL"
    )).fetchall()
    if not rows:
        return

    cx = sum(r[1] for r in rows) / len(rows)
    cy = sum(r[2] for r in rows) / len(rows)
    # Positions innermost -> outermost (distance from the centroid).
    positions = sorted(((r[1], r[2]) for r in rows),
                       key=lambda p: (p[0] - cx) ** 2 + (p[1] - cy) ** 2)

    def tier(owner_id) -> int:
        if owner_id is None:
            return 1          # neutral -> middle
        return 0 if owner_id > 0 else 2   # human -> centre, NPC -> rim

    nodes = sorted(rows, key=lambda r: (tier(r[3]), r[0]))
    db.bulk_update_mappings(
        SpaceNode,
        [{"id": n[0], "x": px, "y": py} for n, (px, py) in zip(nodes, positions)],
    )

    node_ids = [r[0] for r in rows]
    edges = build_galaxy_edges(db, node_ids)
    if not galaxy_graph_connected(set(node_ids), edges):
        raise RuntimeError("0036_compact_by_ownership: rebuilt graph is not fully connected — aborting")
    apply_galaxy_edges(db, edges)


def _m_0037_compact_npc_then_players(db) -> None:
    """Re-pack the galaxy from the centre out in priority order: NPC colonies innermost, then the real
    (human) players, then the neutral (unowned) planets out to the rim. This supersedes the 0036
    arrangement. PERMUTES the existing collision-free positions across nodes — the set of x/y is
    unchanged, only which node sits where — so the guaranteed minimum spacing holds. Each node keeps
    its id / planet / ship / name / items; only its x/y move. Then the edges are rebuilt for the new
    positions and in-flight ships are snapped.

    Tiers, centre -> rim: owner_id < 0 (NPC) -> owner_id > 0 (human) -> owner_id IS NULL (neutral).
    Positions are ordered by distance from the galaxy centroid; nodes by (tier, id); the two are
    zipped so the innermost positions go to NPCs and the outermost to neutrals. No-op on a fresh DB.
    HEAVY at scale (a full rewire); rehearse on a copy of the database first."""
    from game.galaxy_generation import (
        apply_galaxy_edges, build_galaxy_edges, galaxy_graph_connected,
    )
    from models import SpaceNode

    rows = db.execute(text(
        "SELECT sn.id, sn.x, sn.y, p.owner_id "
        "FROM space_nodes sn LEFT JOIN planets p ON p.node_id = sn.id "
        "WHERE sn.x IS NOT NULL AND sn.y IS NOT NULL"
    )).fetchall()
    if not rows:
        return

    cx = sum(r[1] for r in rows) / len(rows)
    cy = sum(r[2] for r in rows) / len(rows)
    # Positions innermost -> outermost (distance from the centroid).
    positions = sorted(((r[1], r[2]) for r in rows),
                       key=lambda p: (p[0] - cx) ** 2 + (p[1] - cy) ** 2)

    def tier(owner_id) -> int:
        if owner_id is None:
            return 2          # neutral -> rim
        return 0 if owner_id < 0 else 1   # NPC -> centre, human -> middle

    nodes = sorted(rows, key=lambda r: (tier(r[3]), r[0]))
    db.bulk_update_mappings(
        SpaceNode,
        [{"id": n[0], "x": px, "y": py} for n, (px, py) in zip(nodes, positions)],
    )

    node_ids = [r[0] for r in rows]
    edges = build_galaxy_edges(db, node_ids)
    if not galaxy_graph_connected(set(node_ids), edges):
        raise RuntimeError("0037_compact_npc_then_players: rebuilt graph is not fully connected — aborting")
    apply_galaxy_edges(db, edges)


def _m_0038_planets_is_sanctuary(db) -> None:
    """Add planets.is_sanctuary (owner-toggled safe zone: no attacks/conquest at the node, plus a
    per-node public chat). Idempotent; a no-op on a freshly created database."""
    db.execute(text(
        "ALTER TABLE planets ADD COLUMN IF NOT EXISTS "
        "is_sanctuary BOOLEAN NOT NULL DEFAULT FALSE"
    ))


def _m_0039_grant_norelec_owner(db) -> None:
    """Grant game-owner to the player 'Norelec' (case-insensitive). Idempotent: a no-op if the player
    is absent or already an owner."""
    db.execute(text(
        "UPDATE players SET is_owner = TRUE "
        "WHERE LOWER(username) = 'norelec' AND is_owner = FALSE"
    ))


def _m_0040_planet_chat_external(db) -> None:
    """Allow Telegram-bridged planet-chat messages with no player author: make sanctuary_messages.sender_id
    nullable and add external_name. Idempotent; a no-op on a freshly created database."""
    db.execute(text("ALTER TABLE sanctuary_messages ALTER COLUMN sender_id DROP NOT NULL"))
    db.execute(text("ALTER TABLE sanctuary_messages ADD COLUMN IF NOT EXISTS external_name VARCHAR(64)"))


def _m_0041_seed_legacy_titles(db) -> None:
    """Widen titles.text and seed the 12 legacy NorelecBot catalog titles (with their original creation
    dates → created_at). Idempotent: ON CONFLICT (text) DO NOTHING, and the ALTER is a no-op when already
    wide enough. Player assignments are intentionally NOT migrated here (old player ids don't map to the
    new game — handled separately). The originals' trailing emoji were lost in the old DB (degraded to
    '?'); they are restored here by inference (medals by rank; themed for the Balocco poet prizes)."""
    db.execute(text("ALTER TABLE titles ALTER COLUMN text TYPE VARCHAR(255)"))
    seed = [
        ('Per poco classificato al contest "Palle di Norelec"', "2017-12-29 16:50:00"),
        ('Ha partecipato al contest "Palle di Norelec"!', "2017-12-29 20:46:41"),
        ('1° classificato al contest "Palle di Norelec" 🥇', "2017-12-29 23:15:07"),
        ('3° classificato al contest "Palle di Norelec" 🥉', "2017-12-29 23:15:41"),
        ('Ha giocato alla prima versione preliminare di NorelecBot!', "2018-01-02 20:19:08"),
        ('Il costume da giullare di Balocco saltimbanco, al terzo che i frammenti riordinò su foglio bianco 🤹', "2018-01-19 16:07:22"),
        ('Il pregiato mandolino di Balocco menestrello, al secondo che tra tutti ha risolto lo stornello 🪕', "2018-01-19 16:09:09"),
        ("La ghirlanda d'alloro di Balocco gran poeta, al primo che novella inviò tutta completa 🏆", "2018-01-19 16:10:56"),
        ('2° classificato al contest "Palle di Norelec" 🥈', "2018-01-29 14:25:51"),
        ('1° classificato alla versione hardcore di NorelecBot 🥇', "2018-03-28 16:04:25"),
        ('2° classificata alla versione hardcore di NorelecBot 🥈', "2018-03-28 16:06:04"),
        ('3° classificata alla versione hardcore di NorelecBot 🥉', "2018-03-28 16:08:18"),
    ]
    for txt, dt in seed:
        epoch = int(datetime.strptime(dt, "%Y-%m-%d %H:%M:%S").replace(tzinfo=timezone.utc).timestamp())
        db.execute(
            text("INSERT INTO titles (text, created_at) VALUES (:t, :c) ON CONFLICT (text) DO NOTHING"),
            {"t": txt, "c": epoch},
        )


def _m_0042_delete_test_title(db) -> None:
    """Remove the throwaway test catalog title 'prova' (any assignments cascade via the FK). Idempotent;
    a no-op if it isn't there."""
    db.execute(text("DELETE FROM titles WHERE LOWER(text) = 'prova'"))


def _m_0043_assign_legacy_titles(db) -> None:
    """Carry the legacy NorelecBot title holdings onto each player's CURRENT account, using the manual
    old→new username mapping. Matches the new player by username (case-insensitive) and the title by its
    catalog text; idempotent (ON CONFLICT DO NOTHING); silently skips players/titles not present. obtained_at
    is set to the title's original creation date."""
    T_PART = 'Ha partecipato al contest "Palle di Norelec"!'
    T_PRE = 'Ha giocato alla prima versione preliminare di NorelecBot!'
    T_JEST = 'Il costume da giullare di Balocco saltimbanco, al terzo che i frammenti riordinò su foglio bianco 🤹'
    T_LAUR = "La ghirlanda d'alloro di Balocco gran poeta, al primo che novella inviò tutta completa 🏆"
    # new username -> the catalog titles that player should hold (Lord_Possum had no new account → omitted).
    grants = {
        "10": [T_PART, T_PRE],
        "Daenaera": [T_PART, T_PRE],
        "Giuuuul": [T_PART, T_PRE, T_JEST],
        "BalloNzoRelec": [T_PART, T_PRE],
        "fedeSpruzz": [T_PART, T_PRE],
        "Pilota": [T_PART],
        "Morbix16": [T_PART, T_PRE],
        "Firefox07": [T_LAUR],
    }
    for username, texts in grants.items():
        pid = db.execute(text("SELECT id FROM players WHERE LOWER(username) = LOWER(:u)"), {"u": username}).scalar()
        if pid is None:
            continue
        for ttext in texts:
            row = db.execute(text("SELECT id, created_at FROM titles WHERE text = :t"), {"t": ttext}).first()
            if row is None:
                continue
            db.execute(
                text("INSERT INTO player_titles (player_id, title_id, obtained_at) VALUES (:p, :ti, :o) "
                     "ON CONFLICT (player_id, title_id) DO NOTHING"),
                {"p": pid, "ti": row[0], "o": row[1]},
            )


def _m_0044_assign_lord_possum_titles(db) -> None:
    """Fix to 0043: Lord_Possum's current account is literally named 'null' (not a missing account), so it
    was wrongly skipped. Grant their legacy titles. Same matching/idempotency as 0043."""
    T_PART = 'Ha partecipato al contest "Palle di Norelec"!'
    T_PRE = 'Ha giocato alla prima versione preliminare di NorelecBot!'
    pid = db.execute(text("SELECT id FROM players WHERE LOWER(username) = LOWER(:u)"), {"u": "null"}).scalar()
    if pid is None:
        return
    for ttext in (T_PART, T_PRE):
        row = db.execute(text("SELECT id, created_at FROM titles WHERE text = :t"), {"t": ttext}).first()
        if row is None:
            continue
        db.execute(
            text("INSERT INTO player_titles (player_id, title_id, obtained_at) VALUES (:p, :ti, :o) "
                 "ON CONFLICT (player_id, title_id) DO NOTHING"),
            {"p": pid, "ti": row[0], "o": row[1]},
        )


def _m_0045_assign_decibelg_titles(db) -> None:
    """Another late addition to 0043: Decibelg's legacy titles (missed in the batch). Current account is
    also named 'Decibelg'. Same matching/idempotency as 0043/0044."""
    T_PART = 'Ha partecipato al contest "Palle di Norelec"!'
    T_PRE = 'Ha giocato alla prima versione preliminare di NorelecBot!'
    pid = db.execute(text("SELECT id FROM players WHERE LOWER(username) = LOWER(:u)"), {"u": "Decibelg"}).scalar()
    if pid is None:
        return
    for ttext in (T_PART, T_PRE):
        row = db.execute(text("SELECT id, created_at FROM titles WHERE text = :t"), {"t": ttext}).first()
        if row is None:
            continue
        db.execute(
            text("INSERT INTO player_titles (player_id, title_id, obtained_at) VALUES (:p, :ti, :o) "
                 "ON CONFLICT (player_id, title_id) DO NOTHING"),
            {"p": pid, "ti": row[0], "o": row[1]},
        )


def _m_0046_fix_the7thdm_titles(db) -> None:
    """Fix to 0043: The7thDM's legacy titles were granted to 'BalloNzoRelec' by mistake — they belong to
    'dddavide' (The7thDM's actual current account). Move both titles: drop them from BalloNzoRelec and grant
    them to dddavide (obtained_at = title's original creation date). Idempotent; skips missing players/titles."""
    T_PART = 'Ha partecipato al contest "Palle di Norelec"!'
    T_PRE = 'Ha giocato alla prima versione preliminare di NorelecBot!'
    wrong = db.execute(text("SELECT id FROM players WHERE LOWER(username) = LOWER(:u)"), {"u": "BalloNzoRelec"}).scalar()
    right = db.execute(text("SELECT id FROM players WHERE LOWER(username) = LOWER(:u)"), {"u": "dddavide"}).scalar()
    for ttext in (T_PART, T_PRE):
        row = db.execute(text("SELECT id, created_at FROM titles WHERE text = :t"), {"t": ttext}).first()
        if row is None:
            continue
        title_id, created_at = row[0], row[1]
        if wrong is not None:
            db.execute(
                text("DELETE FROM player_titles WHERE player_id = :p AND title_id = :ti"),
                {"p": wrong, "ti": title_id},
            )
        if right is not None:
            db.execute(
                text("INSERT INTO player_titles (player_id, title_id, obtained_at) VALUES (:p, :ti, :o) "
                     "ON CONFLICT (player_id, title_id) DO NOTHING"),
                {"p": right, "ti": title_id, "o": created_at},
            )


def _m_0047_ship_jump_columns(db) -> None:
    """Add the waypoint-jump columns to ships: jump_target_node_id (the charging jump's destination),
    jump_ready_epoch_seconds (epoch the charge completes; 0 = no jump), jump_cooldown_until (next-jump
    gate). Idempotent via ADD COLUMN IF NOT EXISTS, and a no-op on a fresh database whose models.py
    already defines them."""
    db.execute(text("ALTER TABLE ships ADD COLUMN IF NOT EXISTS jump_target_node_id BIGINT"))
    db.execute(text("ALTER TABLE ships ADD COLUMN IF NOT EXISTS jump_ready_epoch_seconds BIGINT NOT NULL DEFAULT 0"))
    db.execute(text("ALTER TABLE ships ADD COLUMN IF NOT EXISTS jump_cooldown_until BIGINT NOT NULL DEFAULT 0"))


def _m_0048_drop_waypoint_name(db) -> None:
    """Remove waypoints.name: waypoints are now shown by their node's planet name, with no custom name.
    Idempotent via DROP COLUMN IF EXISTS; a no-op on a fresh database whose models.py never defined it."""
    db.execute(text("ALTER TABLE waypoints DROP COLUMN IF EXISTS name"))


def _m_0049_cleanup_orphan_npc_ships(db) -> None:
    """One-off cleanup of orphaned NPC ships from pre-fix NPC-vs-NPC conquests: when an NPC conquered a
    rival NPC's world the loser's defender ship lingered in orbit beside the new garrison (two NPC ships
    on the planet), because the garrison fight is vs a formula, not the ship. Delete every parked NPC
    ship sitting at a planet owned by a *different* NPC. Player/neutral worlds are untouched (a disabled
    raider left for the player to finish stays). Idempotent: a no-op once there are no such orphans."""
    db.execute(text(
        "DELETE FROM ships s USING planets p "
        "WHERE s.owner_id < 0 AND s.arrival_epoch_seconds = 0 "
        "AND p.node_id = s.current_node_id "
        "AND p.owner_id IS NOT NULL AND p.owner_id < 0 AND p.owner_id <> s.owner_id"
    ))


def _m_0050_cleanup_orphan_npc_ships_player_worlds(db) -> None:
    """Like 0049, but for real players' worlds: a full-HP NPC ship parked at a planet owned by a real
    player (owner_id > 0) is an orphan (e.g. a defender left behind), so delete it. Disabled raiders
    (hp <= 1) are KEPT — those are the 'finish me off for loot' ships a player is meant to destroy.
    Idempotent: a no-op once there are no such orphans."""
    db.execute(text(
        "DELETE FROM ships s USING planets p "
        "WHERE s.owner_id < 0 AND s.arrival_epoch_seconds = 0 AND s.hp > 1 "
        "AND p.node_id = s.current_node_id "
        "AND p.owner_id IS NOT NULL AND p.owner_id > 0"
    ))


def _m_0051_drop_onboarding_columns(db) -> None:
    """Drop the dead players.onboarding_* columns: the onboarding system was removed and nothing reads or
    writes them. Idempotent via DROP COLUMN IF EXISTS; a no-op on a fresh database whose models.py never
    defined them."""
    for col in (
        "onboarding_version",
        "onboarding_home_complete",
        "onboarding_cargo_complete",
        "onboarding_voyage_complete",
        "onboarding_claim_complete",
        "onboarding_completed_at",
    ):
        db.execute(text(f"ALTER TABLE players DROP COLUMN IF EXISTS {col}"))


def _m_0052_players_faction_id(db) -> None:
    """Add players.faction_id (BIGINT, nullable, FK -> factions ON DELETE SET NULL): the faction a
    player belongs to, NULL when unaffiliated. The factions / faction_invites / faction_chat_messages
    tables are new, so create_all() makes them before migrations run; this only adds the column + FK to
    the pre-existing players table. Idempotent via ADD COLUMN IF NOT EXISTS and a guarded FK add (the
    constraint is created only when absent), so a no-op on a fresh database whose models.py already
    defines the column and constraint."""
    db.execute(text("ALTER TABLE players ADD COLUMN IF NOT EXISTS faction_id BIGINT"))
    db.execute(text(
        "DO $$ BEGIN "
        "IF NOT EXISTS (SELECT 1 FROM information_schema.table_constraints "
        "WHERE constraint_name = 'fk_players_faction' AND table_name = 'players') THEN "
        "  ALTER TABLE players ADD CONSTRAINT fk_players_faction "
        "  FOREIGN KEY (faction_id) REFERENCES factions (id) ON DELETE SET NULL; "
        "END IF; "
        "END $$;"
    ))
    db.execute(text("CREATE INDEX IF NOT EXISTS ix_players_faction_id ON players (faction_id)"))


def _m_0053_cleanup_disabled_npc_raiders_player_worlds(db) -> None:
    """One-off cleanup of disabled NPC raiders left at real players' worlds. These are the 1-HP 'finish
    me for loot' wrecks from the old behavior, which migration 0050 deliberately kept. NPC ships now die
    on a failed raid instead of lingering disabled, so these remnants are no longer consistent — delete
    every parked NPC ship with hp <= 1 sitting at a planet owned by a real player. Worlds owned by NPCs
    were already cleared by 0049. Idempotent: a no-op once there are no such wrecks.

    Superseded by 0054, which widens the cleanup to ALL parked 1-HP NPC ships (including those at NPC
    worlds, e.g. a defender beside a failed foreign raider). Kept as-is — applied migrations are never
    rewritten."""
    db.execute(text(
        "DELETE FROM ships s USING planets p "
        "WHERE s.owner_id < 0 AND s.arrival_epoch_seconds = 0 AND s.hp <= 1 "
        "AND p.node_id = s.current_node_id "
        "AND p.owner_id IS NOT NULL AND p.owner_id > 0"
    ))


def _m_0054_cleanup_all_disabled_npc_ships(db) -> None:
    """Widen the 0053 cleanup to EVERY parked NPC ship with hp <= 1, regardless of where it sits. With
    NPC ships now dying on a failed raid (and players' attacks destroying disabled NPC defenders), no
    legitimate NPC ship is ever parked at 1 HP: defenders seed at full HP and a winning raider keeps
    hp >= 2. So any hp <= 1 parked NPC ship is a pre-fix wreck — including the doubles on NPC worlds
    (the planet's full-HP defender beside a failed foreign raider) that 0053 (player worlds only) and
    0049 (full-HP ships only) missed. A planet left without a defender is re-seeded at full HP by the
    tick. Idempotent: a no-op once there are no such wrecks."""
    db.execute(text(
        "DELETE FROM ships WHERE owner_id < 0 AND arrival_epoch_seconds = 0 AND hp <= 1"
    ))


def _m_0055_drop_doronzo_leftovers(db) -> None:
    """Clean up the schema left behind by the retired Doronzo Empire NPC (game/npc_players.py now
    registers Kio only):

    - Rename planets.doronzo_defender_died_at to npc_defender_died_at: it is the respawn marker for
      every NPC's defenders (Kio's included), not a Doronzo-specific field. On a fresh database
      create_all() already made npc_defender_died_at and 0011 re-added the old (empty) column, so when
      both exist the old one is simply dropped.
    - Drop the Doronzo conquest leaderboard columns (players.doronzo_planets_conquered and
      game_state.last_doronzo_*): the leaderboard is gone and nothing reads them. The game_state table
      itself stays as an id-only stub, because earlier migrations (0017, 0025) alter it unconditionally
      and must still run on a fresh database.

    Idempotent: the rename is guarded and the drops use IF EXISTS."""
    db.execute(text(
        "DO $$ BEGIN "
        "IF EXISTS (SELECT 1 FROM information_schema.columns "
        "  WHERE table_name = 'planets' AND column_name = 'doronzo_defender_died_at') THEN "
        "  IF EXISTS (SELECT 1 FROM information_schema.columns "
        "    WHERE table_name = 'planets' AND column_name = 'npc_defender_died_at') THEN "
        "    ALTER TABLE planets DROP COLUMN doronzo_defender_died_at; "
        "  ELSE "
        "    ALTER TABLE planets RENAME COLUMN doronzo_defender_died_at TO npc_defender_died_at; "
        "  END IF; "
        "END IF; END $$"
    ))
    db.execute(text("ALTER TABLE players DROP COLUMN IF EXISTS doronzo_planets_conquered"))
    for col in ("last_doronzo_conqueror_id", "last_doronzo_conquered_planet_id", "last_doronzo_conquest_at"):
        db.execute(text(f"ALTER TABLE game_state DROP COLUMN IF EXISTS {col}"))


def _m_0056_module_ball_colors(db) -> None:
    """Admit the four new singleton ball items (gray, which pays for the ship, plus brown, white
    and black: each ship module now upgrades with its own colour, see MODULE_UPGRADE_BALL) by
    re-creating chk_items_singleton_names with
    their pinned names. Drop + re-add, so it is a no-op on a fresh database whose create_all() already
    built the widened constraint from models.py."""
    db.execute(text("ALTER TABLE item_catalog DROP CONSTRAINT IF EXISTS chk_items_singleton_names"))
    db.execute(text(
        "ALTER TABLE item_catalog ADD CONSTRAINT chk_items_singleton_names CHECK ("
        "(type != 'balls_red'    OR name = 'Red Ball 🔴') "
        "AND (type != 'balls_yellow' OR name = 'Yellow Ball 🟡') "
        "AND (type != 'balls_orange' OR name = 'Orange Ball 🟠') "
        "AND (type != 'balls_blue'   OR name = 'Blue Ball 🔵') "
        "AND (type != 'balls_green'  OR name = 'Green Ball 🟢') "
        "AND (type != 'balls_purple' OR name = 'Purple Ball 🟣') "
        "AND (type != 'balls_gray'   OR name = 'Gray Ball \U0001f518') "
        "AND (type != 'balls_brown'  OR name = 'Brown Ball 🟤') "
        "AND (type != 'balls_white'  OR name = 'White Ball ⚪') "
        "AND (type != 'balls_black'  OR name = 'Black Ball ⚫'))"
    ))


def _m_0057_drop_ship_overvolt(db) -> None:
    """Drop the six ships.overvolt_<slot> toggles added by 0010: the live overvolt mechanic was
    removed (module output is now just its level). DROP COLUMN IF EXISTS, so it is safe on any
    database, including a fresh one where 0010 has just re-added them."""
    for slot in ("weapon", "shields", "sensors", "cloaking", "engine", "terraform"):
        db.execute(text(f"ALTER TABLE ships DROP COLUMN IF EXISTS overvolt_{slot}"))


def _m_0058_drop_unused_columns(db) -> None:
    """Drop columns no code reads any more: planets.stability (production and capacity follow the
    planet level), planets.last_decay_check (planet decay was removed) and the forge-only
    item_catalog.bonus_{yellow,orange,blue,green} / exceptional (module crafting was removed; modules
    level up in place with their own ball colour). DROP COLUMN IF EXISTS, so safe on any database."""
    for col in ("stability", "last_decay_check"):
        db.execute(text(f"ALTER TABLE planets DROP COLUMN IF EXISTS {col}"))
    for col in ("bonus_yellow", "bonus_orange", "bonus_blue", "bonus_green", "exceptional"):
        db.execute(text(f"ALTER TABLE item_catalog DROP COLUMN IF EXISTS {col}"))


def _m_0059_drop_tutorial_owner(db) -> None:
    """Drop planets.tutorial_owner_id: the tutorial is gone, registration hands out a single capital and
    no planet is reserved any more (0032 already blanked every reservation). Rebuild the free-planet
    partial index ix_planets_unassigned on owner_id alone first, since its predicate names the column.
    IF EXISTS / IF NOT EXISTS, so safe on any database (a fresh one gets the new index from create_all)."""
    db.execute(text("DROP INDEX IF EXISTS ix_planets_unassigned"))
    db.execute(text("ALTER TABLE planets DROP COLUMN IF EXISTS tutorial_owner_id"))
    db.execute(text(
        "CREATE INDEX IF NOT EXISTS ix_planets_unassigned ON planets (node_id) WHERE owner_id IS NULL"
    ))


def _m_0060_players_username_lower_unique(db) -> None:
    """Make usernames unique regardless of case: a unique index on lower(username), mirroring
    models.Player's uq_players_username_lower. IF NOT EXISTS, so a no-op on a fresh database whose
    create_all() already made it. Fails (and rolls back) if two players already differ only by case;
    rename one of them first."""
    db.execute(text(
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_players_username_lower ON players (lower(username))"
    ))


def _add_node_fk_column(db, table: str, column: str, constraint: str) -> None:
    db.execute(text(f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS {column} BIGINT"))
    db.execute(text(
        "DO $$ BEGIN "
        "IF NOT EXISTS (SELECT 1 FROM information_schema.table_constraints "
        f"WHERE constraint_name = '{constraint}' AND table_name = '{table}') THEN "
        f"  ALTER TABLE {table} ADD CONSTRAINT {constraint} "
        f"  FOREIGN KEY ({column}) REFERENCES space_nodes (id) ON DELETE SET NULL; "
        "END IF; "
        "END $$;"
    ))


def _m_0061_conquister_return_node(db) -> None:
    """A holder driven out of TheConquister37 goes back where it came from: ships.voyage_origin_node_id
    (where its voyage began) and conquister_throne.return_node_id (the holder's origin), mirroring
    models.py. Guarded, so a no-op on a fresh database."""
    _add_node_fk_column(db, "ships", "voyage_origin_node_id", "fk_ships_voyage_origin")
    _add_node_fk_column(db, "conquister_throne", "return_node_id", "fk_conquister_return_node")


def _m_0062_basic_cloaking_for_all(db) -> None:
    """Every player ship gets a level-1 cloaking module now that the Forge is off and there is no
    other way to obtain one: create the shared 'Basic Cloaking' base module and mount it on each
    player ship (owner_id > 0; NPC and system ships keep none) whose cloaking slot is empty. New
    ships get it at registration (BASE_MODULES in api/services/auth_service.py). Idempotent: ships
    that already carry a cloak are left alone."""
    from repositories.items import get_or_create_base_item
    cloak = get_or_create_base_item(db, "Basic Cloaking", "cloaking", bonus=1)
    db.flush()
    db.execute(
        text("UPDATE ships SET cloaking_id = :c WHERE cloaking_id IS NULL AND owner_id > 0"),
        {"c": cloak.id},
    )


def _m_0063_players_irc_nick(db) -> None:
    """Add players.irc_nick (VARCHAR(32), nullable) and its case-insensitive unique index, mirroring
    models.py: the NickServ-identified IRC nick a player links to take TheConquister37 from the IRC
    channel. Idempotent via IF NOT EXISTS, a no-op on a fresh database."""
    db.execute(text("ALTER TABLE players ADD COLUMN IF NOT EXISTS irc_nick VARCHAR(32)"))
    db.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS uq_players_irc_nick_lower ON players (lower(irc_nick))"))


def _m_0064_npc_player_state_wrecked_at(db) -> None:
    """Add npc_player_state.wrecked_at (BIGINT, nullable), mirroring models.py: when the NPC's single
    hunter ship was left a 1-HP wreck, so it repairs itself after its wait. Idempotent."""
    db.execute(text("ALTER TABLE npc_player_state ADD COLUMN IF NOT EXISTS wrecked_at BIGINT"))


def _m_0065_factions_deputy_id(db) -> None:
    """Add factions.deputy_id (BIGINT, nullable, FK players ON DELETE SET NULL), mirroring models.py: the
    human deputy who invites and kicks in place of an NPC leader. Idempotent."""
    db.execute(text("ALTER TABLE factions ADD COLUMN IF NOT EXISTS deputy_id BIGINT"))
    db.execute(text(
        "DO $$ BEGIN "
        "IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_factions_deputy') THEN "
        "  ALTER TABLE factions ADD CONSTRAINT fk_factions_deputy FOREIGN KEY (deputy_id) "
        "  REFERENCES players(id) ON DELETE SET NULL; "
        "END IF; END $$"
    ))


def _m_0066_npc_player_state_at_work(db) -> None:
    """Add npc_player_state.at_work (BOOLEAN NOT NULL DEFAULT false), mirroring models.py: whether the
    NPC is in its working hours, so leaving and coming back are announced once. Idempotent."""
    db.execute(text("ALTER TABLE npc_player_state ADD COLUMN IF NOT EXISTS at_work BOOLEAN NOT NULL DEFAULT false"))


def _m_0067_ships_attack_recharged_at(db) -> None:
    """Add ships.attack_recharged_at (BIGINT NOT NULL DEFAULT 0), mirroring models.py: the attack
    stamina clock (game/stamina.py); 0 = every ship starts with full charges. Idempotent."""
    db.execute(text("ALTER TABLE ships ADD COLUMN IF NOT EXISTS attack_recharged_at BIGINT NOT NULL DEFAULT 0"))


def _m_0068_quotes_text_md5_unique(db) -> None:
    """Add the unique index uq_quotes_text_md5 on quotes(md5(text)), mirroring models.py: no duplicate quote,
    whatever its length (a plain unique index on text fails past ~2.7 KB). Idempotent."""
    db.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS uq_quotes_text_md5 ON quotes (md5(text))"))


# Ordered list of (id, description, apply_fn). Append new migrations; never reorder or rewrite
# applied ones. Each apply_fn takes a session and must be idempotent.
MIGRATIONS: list[tuple[str, str, Callable]] = [
    (
        "0001_players_doronzo_planets_conquered",
        "Add players.doronzo_planets_conquered (INTEGER NOT NULL DEFAULT 0)",
        _m_0001_players_doronzo_planets_conquered,
    ),
    (
        "0002_doronzo_combat_unlocked",
        "Waive novice protection for the Doronzo Empire NPC (combat_unlocked = TRUE)",
        _m_0002_doronzo_combat_unlocked,
    ),
    (
        "0003_normalize_tutorial_edge_weights",
        "Re-normalize capital-touching node_connections.weight to layout geometry (repair forced tutorial-edge weights)",
        _m_0003_normalize_tutorial_edge_weights,
    ),
    (
        "0004_rename_doronzo_empire",
        "Rename the Doronzo Empire NPC username from 'Impero Doronzo' to 'Doronzo Empire'",
        _m_0004_rename_doronzo_empire,
    ),
    (
        "0005_backfill_ship_hold_capacity",
        "Backfill ships.hold to the doubled cargo formula (level * 20000)",
        _m_0005_backfill_ship_hold_capacity,
    ),
    (
        "0006_name_doronzo_planets",
        "Name Doronzo Empire planets DORONZO-1, DORONZO-2, ... (ordered by node id)",
        _m_0006_name_doronzo_planets,
    ),
    (
        "0007_name_owned_unnamed_planets",
        "Name player-owned planets that have a blank node name ('Lost Colony N')",
        _m_0007_name_owned_unnamed_planets,
    ),
    (
        "0008_drop_dead_ship_columns",
        "Drop vestigial ships.last_regen_check / last_move_check (dead columns, never read or written)",
        _m_0008_drop_dead_ship_columns,
    ),
    (
        "0009_raise_basic_engine_bonus",
        "Raise the shared 'Basic Engine' base module to BASIC_ENGINE_BONUS (starter engine speed)",
        _m_0009_raise_basic_engine_bonus,
    ),
    (
        "0010_ship_overvolt_toggles",
        "Add ships.overvolt_{weapon,shields,sensors,cloaking,engine,terraform} (BOOLEAN NOT NULL DEFAULT FALSE)",
        _m_0010_ship_overvolt_toggles,
    ),
    (
        "0011_planets_doronzo_defender_died_at",
        "Add planets.doronzo_defender_died_at (BIGINT, nullable) for timed Doronzo defender respawn",
        _m_0011_planets_doronzo_defender_died_at,
    ),
    (
        "0012_weaken_doronzo_sensors_cloaking",
        "Lower shared Doronzo Sensors/Cloaking modules to bonus 1 (re-stats existing Sentinels)",
        _m_0012_weaken_doronzo_sensors_cloaking,
    ),
    (
        "0013_raise_doronzo_combat_modules",
        "Raise shared Doronzo combat modules (weapon/shields/engine/terraform/generator/battery) to DORONZO_DEFENDER_COMBAT_BONUS",
        _m_0013_raise_doronzo_combat_modules,
    ),
    (
        "0014_default_ship_stance_defensive",
        "Retire 'neutral' stance: convert ships.stance 'neutral' -> 'defensive' and move the column default to 'defensive'",
        _m_0014_default_ship_stance_defensive,
    ),
    (
        "0015_restat_doronzo_sensors_cloaking",
        "Re-stat shared Doronzo Sensors -> bonus 7 and Doronzo Cloaking -> bonus 0 (re-stats existing Sentinels)",
        _m_0015_restat_doronzo_sensors_cloaking,
    ),
    (
        "0016_remove_doronzo_cloaking",
        "Remove the cloaking slot from Doronzo Sentinels (null cloaking_id) and drop the unused 'Doronzo Cloaking' catalog row",
        _m_0016_remove_doronzo_cloaking,
    ),
    (
        "0017_game_state_last_doronzo_offensive_at",
        "Add game_state.last_doronzo_offensive_at (BIGINT, nullable) for the hourly Doronzo offensive schedule",
        _m_0017_game_state_last_doronzo_offensive_at,
    ),
    (
        "0018_doronzo_negative_npc_id",
        "Re-key the Doronzo Empire NPC to id -1 (NPCs live in the negative id space; insert-repoint-delete across every player FK)",
        _m_0018_doronzo_negative_npc_id,
    ),
    (
        "0020_shift_positive_player_ids",
        "Shift positive player ids down by 1 so players start at 1 (collision-safe two-pass offset shift; no-op when smallest id is already 1); REQUIRES JWT_SECRET_KEY rotation on deploy",
        _m_0020_shift_positive_player_ids,
    ),
    (
        "0021_rename_doronzo_ships_by_node",
        "Rename every Doronzo ship to 'Doronzo Sentinel #<node_id>' (destination while traveling, else current node); two-pass, de-duped, collision-safe against uq_ships_name",
        _m_0021_rename_doronzo_ships_by_node,
    ),
    (
        "0022_doronzo_ships_level_7",
        "Raise existing Doronzo ships to level 7 (one above the player cap), rescaling hull/hold/HP",
        _m_0022_doronzo_ships_level_7,
    ),
    (
        "0023_name_doronzo_planets_by_node",
        "Re-key Doronzo core planet names from DORONZO-<n> to DORONZO-<node_id>; two-pass, collision-safe against the partial unique space_nodes(name) index",
        _m_0023_name_doronzo_planets_by_node,
    ),
    (
        "0024_rename_faction_state_to_npc_player_state",
        "Rename faction_state -> npc_player_state (faction_key -> npc_player_key); guarded DO block that drops the empty create_all stand-in first, so the data-bearing table is renamed in place",
        _m_0024_rename_faction_state_to_npc_player_state,
    ),
    (
        "0025_drop_game_state_last_doronzo_offensive_at",
        "Drop the dead game_state.last_doronzo_offensive_at column (offensive cadence moved to npc_player_state.last_offensive_at)",
        _m_0025_drop_game_state_last_doronzo_offensive_at,
    ),
    (
        "0026_rename_theconquister_ships_by_node",
        "Rename every TheConquister ship from legacy 'TheConquister  #<node>' to 'TheConquister<node_id>'; two-pass, de-duped, collision-safe against uq_ships_name",
        _m_0026_rename_theconquister_ships_by_node,
    ),
    (
        "0027_name_npc_owned_unnamed_planets",
        "Name NPC-owned planets with a blank node name to '<planet_prefix>-<node_id>' (covers Doronzo, TheConquister, Kio via the NPC registry)",
        _m_0027_name_npc_owned_unnamed_planets,
    ),
    (
        "0028_players_color_index",
        "Add players.color_index (INTEGER, nullable): the player's chosen 1-based palette color index (NULL = default rotation)",
        _m_0028_players_color_index,
    ),
    (
        "0029_trim_npc_planets_to_ten",
        "Trim each NPC empire to 10 planets (keep capital + 9 highest-level; delete the rest and their parked garrison ships)",
        _m_0029_trim_npc_planets_to_ten,
    ),
    (
        "0030_reseed_emptied_planet_nodes",
        "Re-seed every planet-type node left without a planet (0029's deletions) as an unclaimed neutral planet; blanks the leftover NPC core name",
        _m_0030_reseed_emptied_planet_nodes,
    ),
    (
        "0031_drop_planet_extra_hues",
        "Drop planets.hue2 / planets.hue3 (viewer now derives land/atmosphere hues from the single hue)",
        _m_0031_drop_planet_extra_hues,
    ),
    (
        "0032_release_tutorial_colonies",
        "Release reserved tutorial colonies (clear planets.tutorial_owner_id) now that onboarding is removed; keeps the column",
        _m_0032_release_tutorial_colonies,
    ),
    (
        "0033_space_node_positions",
        "Add space_nodes.x / space_nodes.y (stored, relaxed map positions; NULL falls back to the id formula)",
        _m_0033_space_node_positions,
    ),
    (
        "0034_space_node_xy_index",
        "Index space_nodes(x, y) for the spatial new-node placement bounding-box query",
        _m_0034_space_node_xy_index,
    ),
    (
        "0035_reposition_galaxy",
        "Re-lay-out the whole galaxy to the current placement (4-arm log-spiral, stored x/y) and rebuild all edges in place; preserves nodes/planets, snaps in-flight ships. Heavy — rehearse on a DB copy",
        _m_0035_reposition_galaxy,
    ),
    (
        "0036_compact_by_ownership",
        "Permute node positions by ownership (humans -> centre, NPCs -> rim, neutrals -> middle) keeping the collision-free spacing, then rebuild all edges and snap in-flight ships. Heavy — rehearse on a DB copy",
        _m_0036_compact_by_ownership,
    ),
    (
        "0037_compact_npc_then_players",
        "Re-pack from the centre out in priority order (NPCs -> real players -> neutrals at the rim) by permuting positions, keeping the collision-free spacing; then rebuild all edges and snap in-flight ships. Heavy — rehearse on a DB copy",
        _m_0037_compact_npc_then_players,
    ),
    (
        "0038_planets_is_sanctuary",
        "Add planets.is_sanctuary (BOOLEAN NOT NULL DEFAULT FALSE) for owner-toggled sanctuary safe zones",
        _m_0038_planets_is_sanctuary,
    ),
    (
        "0039_grant_norelec_owner",
        "Grant game-owner (players.is_owner = TRUE) to the player 'Norelec'",
        _m_0039_grant_norelec_owner,
    ),
    (
        "0040_planet_chat_external",
        "Planet chat: make sanctuary_messages.sender_id nullable and add external_name (Telegram bridge)",
        _m_0040_planet_chat_external,
    ),
    (
        "0041_seed_legacy_titles",
        "Widen titles.text to VARCHAR(255) and seed the 12 legacy NorelecBot catalog titles",
        _m_0041_seed_legacy_titles,
    ),
    (
        "0042_delete_test_title",
        "Remove the throwaway test catalog title 'prova'",
        _m_0042_delete_test_title,
    ),
    (
        "0043_assign_legacy_titles",
        "Assign legacy NorelecBot titles to players' current accounts (old→new username mapping)",
        _m_0043_assign_legacy_titles,
    ),
    (
        "0044_assign_lord_possum_titles",
        "Assign Lord_Possum's legacy titles to the current account 'null' (missed by 0043)",
        _m_0044_assign_lord_possum_titles,
    ),
    (
        "0045_assign_decibelg_titles",
        "Assign Decibelg's legacy titles to the current account 'Decibelg' (missed by 0043)",
        _m_0045_assign_decibelg_titles,
    ),
    (
        "0046_fix_the7thdm_titles",
        "Move The7thDM's legacy titles from BalloNzoRelec (wrong mapping in 0043) to dddavide",
        _m_0046_fix_the7thdm_titles,
    ),
    (
        "0047_ship_jump_columns",
        "Add ships.jump_target_node_id / jump_ready_epoch_seconds / jump_cooldown_until for waypoint jumps",
        _m_0047_ship_jump_columns,
    ),
    (
        "0048_drop_waypoint_name",
        "Drop waypoints.name (waypoints are shown by their node's planet name)",
        _m_0048_drop_waypoint_name,
    ),
    (
        "0049_cleanup_orphan_npc_ships",
        "Delete orphaned NPC ships parked at a planet owned by a different NPC (pre-fix conquest leftovers)",
        _m_0049_cleanup_orphan_npc_ships,
    ),
    (
        "0050_cleanup_orphan_npc_ships_player_worlds",
        "Delete full-HP orphaned NPC ships parked at a real player's planet (keep disabled 'finish me' raiders)",
        _m_0050_cleanup_orphan_npc_ships_player_worlds,
    ),
    (
        "0051_drop_onboarding_columns",
        "Drop the dead players.onboarding_* columns (onboarding system removed)",
        _m_0051_drop_onboarding_columns,
    ),
    (
        "0052_players_faction_id",
        "Add players.faction_id (BIGINT, nullable, FK -> factions ON DELETE SET NULL) for faction membership",
        _m_0052_players_faction_id,
    ),
    (
        "0053_cleanup_disabled_npc_raiders_player_worlds",
        "Delete disabled (hp<=1) NPC raiders parked at real players' worlds (NPC ships now die on a failed raid)",
        _m_0053_cleanup_disabled_npc_raiders_player_worlds,
    ),
    (
        "0054_cleanup_all_disabled_npc_ships",
        "Delete ALL parked disabled (hp<=1) NPC ships anywhere (widens 0053 to NPC-world doubles)",
        _m_0054_cleanup_all_disabled_npc_ships,
    ),
    (
        "0055_drop_doronzo_leftovers",
        "Rename planets.doronzo_defender_died_at to npc_defender_died_at; drop the Doronzo leaderboard columns (players.doronzo_planets_conquered, game_state.last_doronzo_*)",
        _m_0055_drop_doronzo_leftovers,
    ),
    (
        "0056_module_ball_colors",
        "Widen chk_items_singleton_names for the new gray/brown/white/black ball items (gray pays for the ship; one upgrade ball per ship module)",
        _m_0056_module_ball_colors,
    ),
    (
        "0057_drop_ship_overvolt",
        "Drop ships.overvolt_{weapon,shields,sensors,cloaking,engine,terraform}: the live overvolt mechanic was removed",
        _m_0057_drop_ship_overvolt,
    ),
    (
        "0058_drop_unused_columns",
        "Drop planets.stability/last_decay_check and item_catalog.bonus_{yellow,orange,blue,green}/exceptional: no longer used",
        _m_0058_drop_unused_columns,
    ),
    (
        "0059_drop_tutorial_owner",
        "Drop planets.tutorial_owner_id (tutorial removed) and rebuild ix_planets_unassigned on owner_id",
        _m_0059_drop_tutorial_owner,
    ),
    (
        "0060_players_username_lower_unique",
        "Unique index on lower(players.username): usernames are unique regardless of case",
        _m_0060_players_username_lower_unique,
    ),
    (
        "0061_conquister_return_node",
        "Add ships.voyage_origin_node_id and conquister_throne.return_node_id: a kicked throne holder goes back where it came from",
        _m_0061_conquister_return_node,
    ),
    (
        "0062_basic_cloaking_for_all",
        "Mount a level-1 'Basic Cloaking' module on every player ship with an empty cloaking slot",
        _m_0062_basic_cloaking_for_all,
    ),
    (
        "0063_players_irc_nick",
        "Add players.irc_nick (VARCHAR(32)) with a unique index on lower(irc_nick), to link an IRC nick to the account",
        _m_0063_players_irc_nick,
    ),
    (
        "0064_npc_player_state_wrecked_at",
        "Add npc_player_state.wrecked_at (BIGINT): when the NPC's hunter ship was wrecked, so it repairs itself later",
        _m_0064_npc_player_state_wrecked_at,
    ),
    (
        "0065_factions_deputy_id",
        "Add factions.deputy_id (FK players, SET NULL): the human deputy who invites and kicks for an NPC leader",
        _m_0065_factions_deputy_id,
    ),
    (
        "0066_npc_player_state_at_work",
        "Add npc_player_state.at_work (BOOLEAN): whether the NPC is in its working hours (no attacks)",
        _m_0066_npc_player_state_at_work,
    ),
    (
        "0067_ships_attack_recharged_at",
        "Add ships.attack_recharged_at (BIGINT): attack stamina, one charge per ship attack or conquest",
        _m_0067_ships_attack_recharged_at,
    ),
    (
        "0068_quotes_text_md5_unique",
        "Add the unique index uq_quotes_text_md5 on quotes(md5(text)): no duplicate quotes",
        _m_0068_quotes_text_md5_unique,
    ),
]


def applied_ids(db) -> set[str]:
    """Return the already-applied migration ids, creating the bookkeeping table if missing."""
    db.execute(_SCHEMA_MIGRATIONS_DDL)
    db.commit()
    return {row[0] for row in db.execute(text("SELECT id FROM schema_migrations")).all()}


def _prune_old_backups() -> None:
    """Keep only the _BACKUP_KEEP most recent pre-migration dumps so backups/ can't fill the disk."""
    dumps = sorted(
        _BACKUP_DIR.glob("migration-backup-*.sql"),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    for old in dumps[_BACKUP_KEEP:]:
        try:
            old.unlink()
        except OSError:
            logger.warning("Could not remove old migration backup %s", old, exc_info=True)


def _backup_database(next_id: str) -> None:
    """Write a pg_dump snapshot of the database before any pending migration runs, so there is
    always a restore point. Aborts (raises) if the backup cannot be produced — a schema change
    never runs without a backup — unless SKIP_MIGRATION_BACKUP=1 is set (e.g. local dev without
    pg_dump). Keeps the most recent dumps in backups/ (gitignored). PostgreSQL only."""
    if os.getenv("SKIP_MIGRATION_BACKUP") == "1":
        logger.warning("SKIP_MIGRATION_BACKUP=1 — applying migrations WITHOUT a database backup")
        return

    pg_dump = shutil.which("pg_dump")
    if pg_dump is None:
        raise RuntimeError(
            "pg_dump not found on PATH; refusing to migrate without a database backup. "
            "Install the PostgreSQL client tools, or set SKIP_MIGRATION_BACKUP=1 to bypass."
        )

    from database import get_engine

    url = get_engine().url
    if url.get_backend_name() != "postgresql":
        raise RuntimeError(
            f"pre-migration backup supports PostgreSQL only, not {url.get_backend_name()!r}"
        )

    _BACKUP_DIR.mkdir(exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    out_path = _BACKUP_DIR / f"migration-backup-{stamp}-pre-{next_id}.sql"
    cmd = [
        pg_dump,
        "--host", str(url.host or "localhost"),
        "--port", str(url.port or 5432),
        "--username", url.username or "postgres",
        "--dbname", url.database,
        "--no-owner",
        "--no-privileges",
        "--format=plain",
        "--file", str(out_path),
    ]
    env = dict(os.environ)
    if url.password:
        env["PGPASSWORD"] = url.password

    logger.info("Backing up database to %s before migrating", out_path)
    result = subprocess.run(cmd, env=env, capture_output=True, text=True)
    if result.returncode != 0:
        out_path.unlink(missing_ok=True)  # don't leave a partial file looking like a good backup
        raise RuntimeError(
            f"pg_dump failed (exit {result.returncode}); refusing to migrate without a backup. "
            f"stderr: {result.stderr.strip()}"
        )
    _prune_old_backups()


def run_migrations(db=None) -> int:
    """Apply every pending migration in order, recording each in schema_migrations. Idempotent:
    already-applied migrations are skipped. Returns the number applied. Before applying any
    pending migration it writes a pg_dump backup (see _backup_database), so a schema change always
    has a restore point."""
    if db is None:
        from database import get_db
        with get_db() as owned_db:
            return run_migrations(owned_db)

    done = applied_ids(db)
    todo = [m for m in MIGRATIONS if m[0] not in done]
    if not todo:
        logger.info("Schema migrations up to date")
        return 0

    # Back up before touching the schema; raises and stops here if no backup can be written.
    _backup_database(todo[0][0])

    for mid, description, fn in todo:
        logger.info("Applying migration %s: %s", mid, description)
        fn(db)
        db.execute(
            text("INSERT INTO schema_migrations (id, applied_at) VALUES (:id, :at)"),
            {"id": mid, "at": int(time.time())},
        )
        db.commit()  # persist each migration with its record so a later failure can't undo it
    logger.info("Applied %d migration(s)", len(todo))
    return len(todo)
