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
        "ALTER TABLE players ADD COLUMN IF NOT EXISTS onboarding_colony_complete BOOLEAN NOT NULL DEFAULT FALSE",
        "ALTER TABLE players ADD COLUMN IF NOT EXISTS onboarding_completed_at BIGINT NULL",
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
              AND (p.onboarding_completed_at IS NOT NULL OR p.onboarding_colony_complete = TRUE)
        """))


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
