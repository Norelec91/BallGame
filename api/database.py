"""Database dependencies for the API microservice."""
from database import get_db as app_get_db


def get_db():
    """FastAPI dependency that yields a DB session per request."""
    with app_get_db() as db:
        yield db
