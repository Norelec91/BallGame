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
    """Create missing tables and run idempotent startup migrations."""
    engine = get_engine()
    Base.metadata.create_all(engine)
    _run_startup_migrations(engine)


def _run_startup_migrations(engine):
    """Small idempotent schema migrations for existing databases."""
    from sqlalchemy import text

    migrations = [
        "ALTER TABLE players ADD COLUMN IF NOT EXISTS onboarding_version INTEGER NOT NULL DEFAULT 1",
        "ALTER TABLE players ADD COLUMN IF NOT EXISTS onboarding_home_complete BOOLEAN NOT NULL DEFAULT FALSE",
        "ALTER TABLE players ADD COLUMN IF NOT EXISTS onboarding_cargo_complete BOOLEAN NOT NULL DEFAULT FALSE",
        "ALTER TABLE players ADD COLUMN IF NOT EXISTS onboarding_voyage_complete BOOLEAN NOT NULL DEFAULT FALSE",
        # Rename the legacy onboarding_colony_complete column to onboarding_claim_complete
        # (the action is now "claim"). Guarded so it is idempotent: only renames when the
        # old column still exists and the new one does not. create_all() makes the new
        # column on fresh databases, so this no-ops there.
        """
        DO $$
        BEGIN
          IF EXISTS (SELECT 1 FROM information_schema.columns
                     WHERE table_name='players' AND column_name='onboarding_colony_complete')
             AND NOT EXISTS (SELECT 1 FROM information_schema.columns
                     WHERE table_name='players' AND column_name='onboarding_claim_complete')
          THEN
            ALTER TABLE players RENAME COLUMN onboarding_colony_complete TO onboarding_claim_complete;
          END IF;
        END $$;
        """,
        "ALTER TABLE players ADD COLUMN IF NOT EXISTS onboarding_claim_complete BOOLEAN NOT NULL DEFAULT FALSE",
        "ALTER TABLE players ADD COLUMN IF NOT EXISTS onboarding_completed_at BIGINT NULL",
        # Email was removed from accounts: players log in by username only, so the column
        # and its unique constraint are gone.
        "ALTER TABLE players DROP CONSTRAINT IF EXISTS uq_players_email",
        "ALTER TABLE players DROP COLUMN IF EXISTS email",
        # Tighten the name/username columns to the shared 32-char validation limit.
        # create_all() never alters existing columns, so shrink them here. These ALTERs
        # fail loudly if any legacy value is longer than 32 rather than truncating data
        # (the no-silent-mutation stance behind ALLOW_DESTRUCTIVE_SCHEMA_REPAIR).
        "ALTER TABLE players ALTER COLUMN username TYPE VARCHAR(32)",
        "ALTER TABLE players ALTER COLUMN telegram_username TYPE VARCHAR(32)",
        "ALTER TABLE space_nodes ALTER COLUMN name TYPE VARCHAR(32)",
        "ALTER TABLE ships ALTER COLUMN name TYPE VARCHAR(32)",
        "ALTER TABLE item_catalog ALTER COLUMN name TYPE VARCHAR(32)",
        # Speed up the registration planet-assignment queries on existing databases:
        # create_all() only indexes freshly created tables, so add these here too.
        "CREATE INDEX IF NOT EXISTS ix_planets_owner_id ON planets (owner_id)",
        "CREATE INDEX IF NOT EXISTS ix_planets_unassigned ON planets (node_id) "
        "WHERE owner_id IS NULL AND tutorial_owner_id IS NULL",
        # Clusters were removed from the game: the layout is a pure function of node id and the
        # Doronzo Empire is identified by owner, so the grouping column is gone.
        "DROP INDEX IF EXISTS ix_space_nodes_cluster",
        "ALTER TABLE space_nodes DROP COLUMN IF EXISTS cluster",
        # Planet names are globally unique once claimed/named, but unclaimed planets keep
        # an empty node name. Normalize any legacy duplicate non-empty names before adding
        # the partial unique index so startup stays idempotent.
        """
        WITH duplicate_names AS (
            SELECT id, name, ROW_NUMBER() OVER (PARTITION BY name ORDER BY id) AS rn
            FROM space_nodes
            WHERE name <> ''
        )
        UPDATE space_nodes s
        SET name = LEFT(s.name, 100) || ' #' || s.id
        FROM duplicate_names d
        WHERE s.id = d.id AND d.rn > 1
        """,
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_space_nodes_nonempty_name "
        "ON space_nodes (name) WHERE name <> ''",
    ]
    with engine.begin() as con:
        for sql in migrations:
            con.execute(text(sql))
        con.execute(text("""
            UPDATE planets pl
            SET tutorial_owner_id = NULL
            FROM players p
            WHERE pl.owner_id IS NULL
              AND pl.tutorial_owner_id = p.id
              AND (p.onboarding_completed_at IS NOT NULL OR p.onboarding_claim_complete = TRUE)
        """))


@contextmanager
def get_db():
    get_engine()
    db = _SessionLocal()
    try:
        yield db
        db.commit()
        from api.services.after_commit import run_after_commit

        run_after_commit(db)
    except Exception:
        db.rollback()
        from api.services.after_commit import clear_after_commit

        clear_after_commit(db)
        raise
    finally:
        from api.services.after_commit import clear_after_commit

        clear_after_commit(db)
        db.close()
