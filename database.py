import os
import re
import logging
from contextlib import contextmanager
from urllib.parse import quote_plus

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from models import Base

DB_HOST = os.getenv("DB_HOST", "localhost")
DB_PORT = int(os.getenv("DB_PORT", "5432"))
DB_NAME = os.getenv("DB_NAME", "ballgame")
DB_USER = os.getenv("DB_USER", "postgres")
DB_PASSWORD = os.getenv("DB_PASSWORD", "password")
_engine = None
_SessionLocal = None
logger = logging.getLogger(__name__)


def _server_url() -> str:
    password = quote_plus(DB_PASSWORD)
    return f"postgresql+psycopg2://{DB_USER}:{password}@{DB_HOST}:{DB_PORT}/postgres"


def _database_url() -> str:
    password = quote_plus(DB_PASSWORD)
    return f"postgresql+psycopg2://{DB_USER}:{password}@{DB_HOST}:{DB_PORT}/{DB_NAME}"


DATABASE_URL = os.getenv("DATABASE_URL", _database_url())


def ensure_database_exists():
    if not re.fullmatch(r"[A-Za-z0-9_]+", DB_NAME):
        raise ValueError("DB_NAME may contain only letters, numbers, and underscores.")
    server_engine = create_engine(_server_url(), isolation_level="AUTOCOMMIT", pool_pre_ping=True)
    with server_engine.connect() as con:
        from sqlalchemy import text
        exists = con.execute(
            text("SELECT 1 FROM pg_database WHERE datname = :name"),
            {"name": DB_NAME},
        ).first()
        if not exists:
            con.execute(text(f'CREATE DATABASE "{DB_NAME}"'))
    server_engine.dispose()


def get_engine():
    global _engine, _SessionLocal
    if _engine is None:
        ensure_database_exists()
        _engine = create_engine(DATABASE_URL, pool_pre_ping=True)
        _SessionLocal = sessionmaker(bind=_engine)
    return _engine


def create_tables():
    import random as _random
    engine = get_engine()
    from sqlalchemy import text
    # Rename legacy `items` -> `item_catalog` BEFORE create_all, so the renamed
    # ItemCatalog model maps onto existing data instead of creating an empty table.
    # Guarded so it is fully idempotent: only rename when item_catalog does not yet
    # exist AND a legacy items table is present. After migration, create_all recreates
    # `items` as the holdings table, so an unconditional rename would wrongly fire again.
    with engine.connect() as con:
        con.execute(text(
            "DO $$ BEGIN "
            "IF to_regclass('public.item_catalog') IS NULL "
            "AND to_regclass('public.items') IS NOT NULL THEN "
            "  ALTER TABLE items RENAME TO item_catalog; "
            "END IF; END $$"
        ))
        con.commit()
    Base.metadata.create_all(engine)
    with engine.connect() as con:
        # Ship movement timestamps, in conceptual order along a journey
        # (arrival_epoch_seconds predates these and is part of the base table).
        con.execute(text(
            "ALTER TABLE ships ADD COLUMN IF NOT EXISTS initial_departure_epoch_seconds BIGINT DEFAULT 0"
        ))
        con.execute(text(
            "ALTER TABLE ships ADD COLUMN IF NOT EXISTS departure_epoch_seconds BIGINT DEFAULT 0"
        ))
        con.execute(text(
            "ALTER TABLE ships ADD COLUMN IF NOT EXISTS final_arrival_epoch_seconds BIGINT DEFAULT 0"
        ))
        con.execute(text(
            "ALTER TABLE ships ADD COLUMN IF NOT EXISTS paused_epoch_seconds BIGINT DEFAULT 0"
        ))
        con.execute(text("ALTER TABLE planets ADD COLUMN IF NOT EXISTS hue  INT DEFAULT NULL"))
        con.execute(text("ALTER TABLE planets ADD COLUMN IF NOT EXISTS hue2 INT DEFAULT NULL"))
        con.execute(text("ALTER TABLE planets ADD COLUMN IF NOT EXISTS hue3 INT DEFAULT NULL"))
        con.execute(text(
            "ALTER TABLE planets ADD COLUMN IF NOT EXISTS tutorial_owner_id BIGINT NULL"
        ))
        con.execute(text(
            "CREATE INDEX IF NOT EXISTS ix_planets_tutorial_owner_id ON planets (tutorial_owner_id)"
        ))
        con.execute(text(
            "DO $$ BEGIN "
            "IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_planets_tutorial_owner') THEN "
            "ALTER TABLE planets ADD CONSTRAINT fk_planets_tutorial_owner "
            "FOREIGN KEY (tutorial_owner_id) REFERENCES players(id) ON DELETE CASCADE; "
            "END IF; END $$"
        ))
        con.execute(text(
            "UPDATE planets SET "
            "hue  = FLOOR(RANDOM() * 360), "
            "hue2 = FLOOR(RANDOM() * 360), "
            "hue3 = FLOOR(RANDOM() * 360) "
            "WHERE hue IS NULL"
        ))
        con.execute(text(
            "ALTER TABLE players ADD COLUMN IF NOT EXISTS karma INTEGER NOT NULL DEFAULT 0"
        ))
        con.execute(text(
            "DO $$ BEGIN "
            "IF EXISTS (SELECT 1 FROM information_schema.columns "
            "WHERE table_name='players' AND column_name='karma') "
            "AND NOT EXISTS (SELECT 1 FROM information_schema.columns "
            "WHERE table_name='players' AND column_name='ascension') THEN "
            "ALTER TABLE players RENAME COLUMN karma TO ascension; "
            "END IF; END $$"
        ))
        con.execute(text(
            "ALTER TABLE players ADD COLUMN IF NOT EXISTS combat_unlocked BOOLEAN NOT NULL DEFAULT FALSE"
        ))
        for col in (
            "generator_level", "battery_level", "energy", "last_energy_check",
            "mine_level", "deposit_level", "turret_level", "sensors_level",
            "factory_level", "last_factory_check",
        ):
            con.execute(text(f"ALTER TABLE planets DROP COLUMN IF EXISTS {col}"))

        con.execute(text(
            "ALTER TABLE item_catalog ADD COLUMN IF NOT EXISTS usable BOOLEAN NOT NULL DEFAULT FALSE"
        ))

        # --- Unify inventory: ship_items / planet_items / space_depots -> items ---
        # Idempotent: to_regclass returns NULL once the source table is dropped.
        con.execute(text(
            "DO $$ BEGIN "
            "IF to_regclass('public.ship_items') IS NOT NULL THEN "
            "  INSERT INTO items (catalog_id, ship_id, quantity) "
            "    SELECT item_id, ship_id, quantity FROM ship_items; "
            "  DROP TABLE ship_items; "
            "END IF; "
            "IF to_regclass('public.planet_items') IS NOT NULL THEN "
            "  INSERT INTO items (catalog_id, planet_id, quantity) "
            "    SELECT item_id, planet_id, quantity FROM planet_items; "
            "  DROP TABLE planet_items; "
            "END IF; "
            "IF to_regclass('public.space_depots') IS NOT NULL THEN "
            "  INSERT INTO items (catalog_id, node_id, quantity) "
            "    SELECT item_id, node_id, quantity FROM space_depots; "
            "  DROP TABLE space_depots; "
            "END IF; "
            "END $$"
        ))

        # --- Drop orphaned legacy tables ---
        # chat_messages: old per-node chat, replaced by direct_messages.
        # push_subscriptions: old Web Push subscriptions, replaced by fcm_tokens.
        # No model maps these and no code references them. Idempotent.
        con.execute(text("DROP TABLE IF EXISTS chat_messages"))
        con.execute(text("DROP TABLE IF EXISTS push_subscriptions"))
        con.commit()

        # --- Remove legacy debug 'Test Item' seed ---
        # Earlier startups seeded a 'usable_test' / 'Test Item' catalog row and gave
        # one copy to every ship. Drop it; its item rows cascade via fk_items_catalog.
        con.execute(text("DELETE FROM item_catalog WHERE type = 'usable_test'"))
        con.commit()

        # --- Colored balls migration ---
        con.execute(text(
            "ALTER TABLE planets ADD COLUMN IF NOT EXISTS ball_color VARCHAR(16) NULL"
        ))
        con.execute(text(
            "UPDATE planets SET ball_color = 'red' WHERE is_capital = TRUE"
        ))
        con.commit()

        # Assign random colors to non-capital planets that have no color yet
        from game.constants import BALL_COLORS, BALL_COLOR_WEIGHTS
        rows = con.execute(text(
            "SELECT id FROM planets WHERE ball_color IS NULL AND is_capital = FALSE"
        )).fetchall()
        if rows:
            for (planet_id,) in rows:
                color = _random.choices(BALL_COLORS, weights=BALL_COLOR_WEIGHTS, k=1)[0]
                con.execute(text(
                    "UPDATE planets SET ball_color = :color WHERE id = :pid"
                ), {"color": color, "pid": planet_id})
            con.commit()

        con.execute(text(
            "UPDATE planets SET ball_color = 'red' WHERE ball_color IS NULL"
        ))
        con.execute(text(
            "ALTER TABLE planets ALTER COLUMN ball_color SET NOT NULL"
        ))
        con.execute(text(
            "ALTER TABLE planets ALTER COLUMN ball_color SET DEFAULT 'red'"
        ))

        # Drop old constraint before renaming items (constraint may still use old names without emoji)
        con.execute(text(
            "ALTER TABLE item_catalog DROP CONSTRAINT IF EXISTS chk_items_singleton_names"
        ))

        # Migrate existing generic Ball item to Red Ball (with emoji)
        con.execute(text(
            "UPDATE item_catalog SET type = 'balls_red', name = 'Red Ball \U0001f534' WHERE type = 'balls'"
        ))
        # Add emojis to any already-migrated ball items that are missing them
        con.execute(text("UPDATE item_catalog SET name = 'Red Ball \U0001f534'    WHERE type = 'balls_red'    AND name = 'Red Ball'"))
        con.execute(text("UPDATE item_catalog SET name = 'Yellow Ball \U0001f7e1' WHERE type = 'balls_yellow' AND name = 'Yellow Ball'"))
        con.execute(text("UPDATE item_catalog SET name = 'Orange Ball \U0001f7e0' WHERE type = 'balls_orange' AND name = 'Orange Ball'"))
        con.execute(text("UPDATE item_catalog SET name = 'Blue Ball \U0001f535'   WHERE type = 'balls_blue'   AND name = 'Blue Ball'"))
        con.execute(text("UPDATE item_catalog SET name = 'Green Ball \U0001f7e2'  WHERE type = 'balls_green'  AND name = 'Green Ball'"))
        con.execute(text("UPDATE item_catalog SET name = 'Purple Ball \U0001f7e3' WHERE type = 'balls_purple' AND name = 'Purple Ball'"))

        # Re-add constraint with emoji names
        con.execute(text(
            "ALTER TABLE ships ADD COLUMN IF NOT EXISTS stance VARCHAR(32) NOT NULL DEFAULT 'neutral'"
        ))
        con.execute(text(
            "DO $$ BEGIN "
            "IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_ships_generator') THEN "
            "ALTER TABLE ships ADD CONSTRAINT fk_ships_generator "
            "FOREIGN KEY (generator_id) REFERENCES item_catalog(id) ON DELETE SET NULL; "
            "END IF; END $$"
        ))
        con.execute(text(
            "DO $$ BEGIN "
            "IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_ships_battery') THEN "
            "ALTER TABLE ships ADD CONSTRAINT fk_ships_battery "
            "FOREIGN KEY (battery_id) REFERENCES item_catalog(id) ON DELETE SET NULL; "
            "END IF; END $$"
        ))

        con.execute(text(
            "ALTER TABLE item_catalog ADD CONSTRAINT chk_items_singleton_names CHECK ("
            " (type != 'balls_red'    OR name = 'Red Ball \U0001f534') "
            " AND (type != 'balls_yellow' OR name = 'Yellow Ball \U0001f7e1') "
            " AND (type != 'balls_orange' OR name = 'Orange Ball \U0001f7e0') "
            " AND (type != 'balls_blue'   OR name = 'Blue Ball \U0001f535') "
            " AND (type != 'balls_green'  OR name = 'Green Ball \U0001f7e2') "
            " AND (type != 'balls_purple' OR name = 'Purple Ball \U0001f7e3')"
            ")"
        ))
        con.commit()

        # --- Colored module bonus columns ---
        for col in ("bonus_yellow", "bonus_orange", "bonus_blue", "bonus_green"):
            con.execute(text(
                f"ALTER TABLE item_catalog ADD COLUMN IF NOT EXISTS {col} BIGINT NOT NULL DEFAULT 0"
            ))
        con.execute(text(
            "ALTER TABLE item_catalog ADD COLUMN IF NOT EXISTS exceptional BOOLEAN NOT NULL DEFAULT FALSE"
        ))
        con.commit()


@contextmanager
def get_db():
    get_engine()
    db = _SessionLocal()
    try:
        yield db
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()
