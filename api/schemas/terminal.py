"""DTOs for the external-service terminal web API: the player-facing chat poll and
the external-service inbox/outbox."""
from typing import List

from pydantic import BaseModel, Field

from api.schemas.limits import CHAT_MESSAGE_MAX_LENGTH


class TerminalMessageResponse(BaseModel):
    id: int
    direction: str   # "in" (player -> service) | "out" (service -> player)
    text: str
    created_at: int

    @classmethod
    def from_msg(cls, msg) -> "TerminalMessageResponse":
        return cls(id=msg.id, direction=msg.direction, text=msg.text, created_at=msg.created_at)


class TerminalMessagesResponse(BaseModel):
    messages: List[TerminalMessageResponse]
    count: int


class TerminalInputRequest(BaseModel):
    text: str = Field(..., max_length=CHAT_MESSAGE_MAX_LENGTH)


# ── owner-facing (manage your own terminals) ──────────────────────────────────
class OwnedTerminalResponse(BaseModel):
    id: int
    name: str
    token: str
    created_at: int


class OwnedTerminalsResponse(BaseModel):
    terminals: List[OwnedTerminalResponse]
    count: int


class RotateTokenResponse(BaseModel):
    id: int
    token: str


# ── external-service facing (authenticated by the per-terminal token) ──────────
class TerminalInboundMessage(BaseModel):
    id: int
    session_token: str   # the conversation to answer
    text: str
    created_at: int


class TerminalInboundResponse(BaseModel):
    messages: List[TerminalInboundMessage]
    count: int


class TerminalOutboundRequest(BaseModel):
    session_token: str = Field(..., max_length=64)
    text: str = Field(..., max_length=CHAT_MESSAGE_MAX_LENGTH)
