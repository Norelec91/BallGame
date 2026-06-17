import time

from sqlalchemy.orm import Session

from models import DirectMessage, PlanetChatMessage


def get_conversation(db: Session, player_a: int, player_b: int, limit: int = 50) -> list:
    return (
        db.query(DirectMessage)
        .filter(
            ((DirectMessage.sender_id == player_a) & (DirectMessage.recipient_id == player_b))
            | ((DirectMessage.sender_id == player_b) & (DirectMessage.recipient_id == player_a))
        )
        .order_by(DirectMessage.created_at.asc())
        .limit(limit)
        .all()
    )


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
    return (
        db.query(PlanetChatMessage)
        .filter(PlanetChatMessage.node_id == node_id)
        .order_by(PlanetChatMessage.created_at.asc())
        .limit(limit)
        .all()
    )


def add_planet_chat_message(db: Session, node_id: int, sender_id: int, text: str) -> PlanetChatMessage:
    msg = PlanetChatMessage(
        node_id=node_id,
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
