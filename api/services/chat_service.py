from fastapi import HTTPException

from api.schemas.chat import (
    ConversationResponse,
    DirectMessageResponse,
    SanctuaryChatResponse,
    SanctuaryMessageResponse,
)
from api.schemas.limits import CHAT_MESSAGE_MAX_LENGTH
from api.services.after_commit import publish_after_commit
from models import Planet, Ship
from repositories.chat import (
    add_direct_message,
    add_sanctuary_message,
    get_conversation,
    get_sanctuary_messages,
)
from repositories.notifications import add_notification


def get_dm_history(db, sender_id: int, recipient_id: int) -> ConversationResponse:
    msgs = [DirectMessageResponse.from_msg(m) for m in get_conversation(db, sender_id, recipient_id)]
    return ConversationResponse(messages=msgs, count=len(msgs))


def send_direct_message(db, ship, recipient_id: int, text: str) -> DirectMessageResponse:
    text = text.strip()
    if not text:
        raise HTTPException(422, "Message cannot be empty")
    if len(text) > 500:
        raise HTTPException(422, "Message too long (max 500 chars)")
    msg = add_direct_message(db, ship.owner_id, recipient_id, text)
    db.flush()
    response = DirectMessageResponse.from_msg(msg)
    publish_after_commit(db, recipient_id, "chat", response.model_dump())
    sender_name = msg.sender.username if msg.sender else "?"
    add_notification(db, recipient_id, f"Message from {sender_name}: {text[:60]}", push=True, toast=True)
    return response


def _sanctuary_node_or_400(db, ship) -> int:
    """Validate the ship is present at a sanctuary (arrived, on the node) and return that node id."""
    if ship.arrival_epoch_seconds != 0:
        raise HTTPException(400, "Ship must be at the sanctuary")
    node_id = ship.current_node_id
    if node_id is None:
        raise HTTPException(400, "Ship has no position")
    planet = db.query(Planet).filter(Planet.node_id == node_id).first()
    if planet is None or not planet.is_sanctuary:
        raise HTTPException(400, "Not at a sanctuary")
    return node_id


def get_sanctuary_history(db, ship) -> SanctuaryChatResponse:
    node_id = _sanctuary_node_or_400(db, ship)
    msgs = [SanctuaryMessageResponse.from_msg(m) for m in get_sanctuary_messages(db, node_id)]
    return SanctuaryChatResponse(messages=msgs, count=len(msgs))


def send_sanctuary_message(db, ship, text: str) -> SanctuaryMessageResponse:
    node_id = _sanctuary_node_or_400(db, ship)
    text = text.strip()
    if not text:
        raise HTTPException(422, "Message cannot be empty")
    if len(text) > CHAT_MESSAGE_MAX_LENGTH:
        raise HTTPException(422, f"Message too long (max {CHAT_MESSAGE_MAX_LENGTH} chars)")
    msg = add_sanctuary_message(db, node_id, ship.owner_id, text)
    db.flush()
    response = SanctuaryMessageResponse.from_msg(msg)
    # Live delivery to everyone currently present at this sanctuary (one push per distinct owner).
    payload = response.model_dump()
    notified: set[int] = set()
    for present in db.query(Ship).filter(
        Ship.current_node_id == node_id,
        Ship.arrival_epoch_seconds == 0,
    ).all():
        if present.owner_id and present.owner_id not in notified:
            publish_after_commit(db, present.owner_id, "sanctuary_chat", payload)
            notified.add(present.owner_id)
    return response
