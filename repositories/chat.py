import time

from sqlalchemy.orm import Session

from models import DirectMessage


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
