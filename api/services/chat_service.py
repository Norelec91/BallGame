from fastapi import HTTPException, status

from api.schemas.chat import (
    ConversationResponse,
    DirectMessageResponse,
    PlanetChatMessageResponse,
    PlanetChatResponse,
)
from api.schemas.faction import FactionChatMessageResponse, FactionChatResponse
from api.schemas.limits import CHAT_MESSAGE_MAX_LENGTH
from api.services.after_commit import enqueue_after_commit, publish_after_commit
from models import Planet, Player, Ship
from repositories.chat import (
    add_direct_message,
    add_faction_chat_message,
    add_planet_chat_message,
    get_conversation,
    get_faction_chat_messages,
    get_planet_chat_messages,
)
from repositories.factions import get_members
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


def _planet_chat_node_or_400(db, ship) -> int:
    """Validate the ship is present at a planet-chat-enabled planet (a sanctuary: arrived, on the node)
    and return that node id."""
    if ship.arrival_epoch_seconds != 0:
        raise HTTPException(400, "Ship must be at the planet")
    node_id = ship.current_node_id
    if node_id is None:
        raise HTTPException(400, "Ship has no position")
    planet = db.query(Planet).filter(Planet.node_id == node_id).first()
    if planet is None or not planet.is_sanctuary:
        raise HTTPException(400, "Planet chat is not available here")
    return node_id


def get_planet_chat_history(db, ship) -> PlanetChatResponse:
    node_id = _planet_chat_node_or_400(db, ship)
    msgs = [PlanetChatMessageResponse.from_msg(m) for m in get_planet_chat_messages(db, node_id)]
    return PlanetChatResponse(messages=msgs, count=len(msgs))


def send_planet_chat_message(db, ship, text: str) -> PlanetChatMessageResponse:
    node_id = _planet_chat_node_or_400(db, ship)
    text = text.strip()
    if not text:
        raise HTTPException(422, "Message cannot be empty")
    if len(text) > CHAT_MESSAGE_MAX_LENGTH:
        raise HTTPException(422, f"Message too long (max {CHAT_MESSAGE_MAX_LENGTH} chars)")
    msg = add_planet_chat_message(db, node_id, ship.owner_id, text)
    db.flush()
    response = PlanetChatMessageResponse.from_msg(msg)
    # Live delivery to everyone currently present at this planet (one push per distinct owner).
    payload = response.model_dump()
    notified: set[int] = set()
    for present in db.query(Ship).filter(
        Ship.current_node_id == node_id,
        Ship.arrival_epoch_seconds == 0,
    ).all():
        if present.owner_id and present.owner_id not in notified:
            publish_after_commit(db, present.owner_id, "planet_chat", payload)
            notified.add(present.owner_id)
    # Mirror to the Telegram group when this is the bridged sanctuary (fires only on commit).
    from api.services import telegram_chat_bridge_service
    if telegram_chat_bridge_service.is_bridge_node(db, node_id):
        enqueue_after_commit(db, lambda: telegram_chat_bridge_service.forward_to_group(response.sender_username, text))
    return response


def _faction_id_or_400(player: Player) -> int:
    if not player.faction_id:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "You are not in a faction")
    return player.faction_id


def get_faction_chat_history(db, player) -> FactionChatResponse:
    faction_id = _faction_id_or_400(player)
    msgs = [FactionChatMessageResponse.from_msg(m) for m in get_faction_chat_messages(db, faction_id)]
    return FactionChatResponse(messages=msgs, count=len(msgs))


def send_faction_chat_message(db, player, text: str) -> FactionChatMessageResponse:
    faction_id = _faction_id_or_400(player)
    text = text.strip()
    if not text:
        raise HTTPException(422, "Message cannot be empty")
    if len(text) > CHAT_MESSAGE_MAX_LENGTH:
        raise HTTPException(422, f"Message too long (max {CHAT_MESSAGE_MAX_LENGTH} chars)")
    msg = add_faction_chat_message(db, faction_id, player.id, text)
    db.flush()
    response = FactionChatMessageResponse.from_msg(msg)
    # Live delivery to every faction member (including the sender, so other open tabs update).
    payload = response.model_dump()
    for member in get_members(db, faction_id):
        publish_after_commit(db, member.id, "faction_chat", payload)
    return response
