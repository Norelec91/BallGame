from typing import List

from pydantic import BaseModel, Field

from api.schemas.limits import CHAT_MESSAGE_MAX_LENGTH


class DirectMessageResponse(BaseModel):
    id: int
    sender_id: int
    sender_username: str
    recipient_id: int
    text: str
    created_at: int

    @classmethod
    def from_msg(cls, msg) -> "DirectMessageResponse":
        return cls(
            id=msg.id,
            sender_id=msg.sender_id,
            sender_username=msg.sender.username if msg.sender else "?",
            recipient_id=msg.recipient_id,
            text=msg.text,
            created_at=msg.created_at,
        )


class ConversationResponse(BaseModel):
    messages: List[DirectMessageResponse]
    count: int


class DmSendRequest(BaseModel):
    text: str = Field(..., max_length=CHAT_MESSAGE_MAX_LENGTH)


class PlanetChatMessageResponse(BaseModel):
    id: int
    node_id: int
    sender_id: int
    sender_username: str
    text: str
    created_at: int

    @classmethod
    def from_msg(cls, msg) -> "PlanetChatMessageResponse":
        return cls(
            id=msg.id,
            node_id=msg.node_id,
            sender_id=msg.sender_id,
            sender_username=msg.sender.username if msg.sender else "?",
            text=msg.text,
            created_at=msg.created_at,
        )


class PlanetChatResponse(BaseModel):
    messages: List[PlanetChatMessageResponse]
    count: int


class PlanetChatSendRequest(BaseModel):
    text: str = Field(..., max_length=CHAT_MESSAGE_MAX_LENGTH)
