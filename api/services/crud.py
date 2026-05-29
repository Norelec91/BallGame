"""Small shared CRUD helpers for API services."""
from typing import Any, Optional, Type, TypeVar

from sqlalchemy.orm import Session
from sqlalchemy.sql.elements import ColumnElement

ModelT = TypeVar("ModelT")


def get_by_id(db: Session, model: Type[ModelT], item_id: int) -> Optional[ModelT]:
    return db.get(model, item_id)


def get_all(db: Session, model: Type[ModelT], skip: int = 0, limit: int = 100) -> list[ModelT]:
    return db.query(model).offset(skip).limit(limit).all()


def get_by_field(db: Session, model: Type[ModelT], field, value: Any) -> Optional[ModelT]:
    return db.query(model).filter(field == value).first()


def list_by_field(db: Session, model: Type[ModelT], field, value: Any) -> list[ModelT]:
    return db.query(model).filter(field == value).all()


def list_where(
    db: Session,
    model: Type[ModelT],
    *conditions: ColumnElement[bool],
    skip: int = 0,
    limit: int = 100,
) -> list[ModelT]:
    return db.query(model).filter(*conditions).offset(skip).limit(limit).all()


def get_where(db: Session, model: Type[ModelT], *conditions: ColumnElement[bool]) -> Optional[ModelT]:
    return db.query(model).filter(*conditions).first()


def count_where(db: Session, model: Type[ModelT], *conditions: ColumnElement[bool]) -> int:
    return db.query(model).filter(*conditions).count()


def create(db: Session, model: Type[ModelT], data: dict[str, Any]) -> ModelT:
    item = model(**data)
    db.add(item)
    db.commit()
    db.refresh(item)
    return item


def update(db: Session, model: Type[ModelT], item_id: int, data: dict[str, Any]) -> Optional[ModelT]:
    item = get_by_id(db, model, item_id)
    if item is None:
        return None
    for key, value in data.items():
        setattr(item, key, value)
    db.commit()
    db.refresh(item)
    return item


def delete(db: Session, model: Type[ModelT], item_id: int) -> bool:
    item = get_by_id(db, model, item_id)
    if item is None:
        return False
    db.delete(item)
    db.commit()
    return True


def count(db: Session, model: Type[ModelT]) -> int:
    return db.query(model).count()
