import time

from sqlalchemy.orm import Session

from models import DirectMessage, FactionChatMessage, PlanetChatMessage


def get_conversation(db: Session, player_a: int, player_b: int, limit: int = 50) -> list:
    # The most recent `limit` messages, returned oldest→newest (asc + limit would return the OLDEST 50).
    rows = (
        db.query(DirectMessage)
        .filter(
            ((DirectMessage.sender_id == player_a) & (DirectMessage.recipient_id == player_b))
            | ((DirectMessage.sender_id == player_b) & (DirectMessage.recipient_id == player_a))
        )
        .order_by(DirectMessage.created_at.desc(), DirectMessage.id.desc())
        .limit(limit)
        .all()
    )
    return list(reversed(rows))


def add_direct_message(db: Session, sender_id: int, recipient_id: int, text: str) -> DirectMessage:
    msg = DirectMessage(
        sender_id=sender_id,
        recipient_id=recipient_id,
        text=text,
        created_at=int(time.time()),
    )
    db.add(msg)
    return msg


def get_planet_chat_messages(db: Session, node_id: int, limit: int = 50) -> list:
    # The most recent `limit` messages, returned oldest→newest. Ordering asc + limit returned the OLDEST
    # 50 instead, so once a room passed 50 messages the history froze on the old ones and new posts never
    # showed on reload.
    rows = (
        db.query(PlanetChatMessage)
        .filter(PlanetChatMessage.node_id == node_id)
        .order_by(PlanetChatMessage.created_at.desc(), PlanetChatMessage.id.desc())
        .limit(limit)
        .all()
    )
    return list(reversed(rows))


def add_planet_chat_message(db: Session, node_id: int, sender_id: int, text: str) -> PlanetChatMessage:
    msg = PlanetChatMessage(
        node_id=node_id,
        sender_id=sender_id,
        text=text,
        created_at=int(time.time()),
    )
    db.add(msg)
    return msg


def get_faction_chat_messages(db: Session, faction_id: int, limit: int = 50) -> list:
    # The most recent `limit` messages, returned oldest→newest (mirrors get_planet_chat_messages).
    rows = (
        db.query(FactionChatMessage)
        .filter(FactionChatMessage.faction_id == faction_id)
        .order_by(FactionChatMessage.created_at.desc(), FactionChatMessage.id.desc())
        .limit(limit)
        .all()
    )
    return list(reversed(rows))


def add_faction_chat_message(db: Session, faction_id: int, sender_id: int, text: str) -> FactionChatMessage:
    msg = FactionChatMessage(
        faction_id=faction_id,
        sender_id=sender_id,
        text=text,
        created_at=int(time.time()),
    )
    db.add(msg)
    return msg


def add_external_planet_chat_message(db: Session, node_id: int, external_name: str, text: str) -> PlanetChatMessage:
    """A planet-chat message with no player author (bridged in from Telegram); external_name is the display name."""
    msg = PlanetChatMessage(
        node_id=node_id,
        sender_id=None,
        external_name=external_name,
        text=text,
        created_at=int(time.time()),
    )
    db.add(msg)
    return msg
