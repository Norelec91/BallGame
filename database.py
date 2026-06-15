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
        # pool_size/max_overflow raised above SQLAlchemy's 5/10 defaults: the map endpoints can hold a
        # connection through their response, so a few concurrent map loads exhausted the default 15 and
        # timed out (QueuePool limit reached). 10 + 20 = 30 max stays well under Postgres' default 100.
        _engine = create_engine(DATABASE_URL, pool_pre_ping=True, pool_size=10, max_overflow=20)
        _SessionLocal = sessionmaker(bind=_engine)
    return _engine


def create_tables():
    """Create all tables from the ORM models."""
    engine = get_engine()
    Base.metadata.create_all(engine)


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
