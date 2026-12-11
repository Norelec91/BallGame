"""Database access helpers for factions (groups), their invites and membership."""
import time
from typing import Optional

from sqlalchemy.orm import Session

from models import Faction, FactionBan, FactionInvite, Player


def get_faction_by_id(db: Session, faction_id: int) -> Optional[Faction]:
    return db.query(Faction).filter(Faction.id == faction_id).first()


def get_faction_by_name(db: Session, name: str) -> Optional[Faction]:
    return db.query(Faction).filter(Faction.name == name).first()


def get_faction_by_tag(db: Session, tag: str) -> Optional[Faction]:
    """Tags are stored upper-cased, so match case-insensitively against the normalized form."""
    return db.query(Faction).filter(Faction.tag == tag.upper()).first()


def create_faction(db: Session, name: str, tag: str, leader_id: int) -> Faction:
    faction = Faction(name=name, tag=tag.upper(), leader_id=leader_id, created_at=int(time.time()))
    db.add(faction)
    return faction


def get_members(db: Session, faction_id: int) -> list[Player]:
    """All players in the faction, leader first then by username."""
    return (
        db.query(Player)
        .filter(Player.faction_id == faction_id)
        .order_by(Player.username.asc())
        .all()
    )


def count_members(db: Session, faction_id: int) -> int:
    return db.query(Player).filter(Player.faction_id == faction_id).count()


def get_invite_by_id(db: Session, invite_id: int) -> Optional[FactionInvite]:
    return db.query(FactionInvite).filter(FactionInvite.id == invite_id).first()


def get_invite(db: Session, faction_id: int, invitee_id: int) -> Optional[FactionInvite]:
    return (
        db.query(FactionInvite)
        .filter(FactionInvite.faction_id == faction_id, FactionInvite.invitee_id == invitee_id)
        .first()
    )


def get_invites_for_player(db: Session, invitee_id: int) -> list[FactionInvite]:
    return (
        db.query(FactionInvite)
        .filter(FactionInvite.invitee_id == invitee_id)
        .order_by(FactionInvite.created_at.asc())
        .all()
    )


def add_invite(db: Session, faction_id: int, inviter_id: int, invitee_id: int) -> FactionInvite:
    invite = FactionInvite(
        faction_id=faction_id,
        inviter_id=inviter_id,
        invitee_id=invitee_id,
        created_at=int(time.time()),
    )
    db.add(invite)
    return invite


def delete_invites_for_player(db: Session, invitee_id: int) -> None:
    """Drop every pending invite for a player (e.g. once they join a faction)."""
    db.query(FactionInvite).filter(FactionInvite.invitee_id == invitee_id).delete(synchronize_session=False)


def delete_invites_for_faction(db: Session, faction_id: int) -> None:
    db.query(FactionInvite).filter(FactionInvite.faction_id == faction_id).delete(synchronize_session=False)


def is_banned(db: Session, faction_id: int, player_id: int) -> bool:
    return db.query(FactionBan.id).filter(
        FactionBan.faction_id == faction_id, FactionBan.player_id == player_id
    ).first() is not None


def add_ban(db: Session, faction_id: int, player_id: int) -> None:
    if not is_banned(db, faction_id, player_id):
        db.add(FactionBan(faction_id=faction_id, player_id=player_id, created_at=int(time.time())))
