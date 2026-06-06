from fastapi import HTTPException

from api.schemas.chat import ConversationResponse, DirectMessageResponse
from api.services.after_commit import publish_after_commit
from repositories.chat import add_direct_message, get_conversation
from repositories.notifications import add_notification
from repositories.ships import ships_in_orbit_with_tier


def get_dm_history(db, sender_id: int, recipient_id: int) -> ConversationResponse:
    msgs = [DirectMessageResponse.from_msg(m) for m in get_conversation(db, sender_id, recipient_id)]
    return ConversationResponse(messages=msgs, count=len(msgs))


def send_direct_message(db, ship, recipient_id: int, text: str) -> DirectMessageResponse:
    if ship.arrival_epoch_seconds != 0:
        raise HTTPException(400, "Ship must be docked to send a message")
    detectable_ids = {s.owner_id for s, _ in ships_in_orbit_with_tier(db, ship)}
    if recipient_id not in detectable_ids:
        raise HTTPException(403, "Recipient not in sensor range")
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
