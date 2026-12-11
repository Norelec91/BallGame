"""Pydantic schemas for factions."""
from typing import List, Optional

from pydantic import BaseModel, Field

from api.schemas.limits import (
    CHAT_MESSAGE_MAX_LENGTH,
    FACTION_NAME_MAX_LENGTH,
    FACTION_TAG_MAX_LENGTH,
)


class CreateFactionRequest(BaseModel):
    name: str = Field(..., max_length=FACTION_NAME_MAX_LENGTH)
    tag: str = Field(..., min_length=1, max_length=FACTION_TAG_MAX_LENGTH)


class InviteRequest(BaseModel):
    player_id: int


class TransferRequest(BaseModel):
    player_id: int


class FactionMember(BaseModel):
    id: int
    username: str
    is_leader: bool
    is_deputy: bool = False


class FactionSummary(BaseModel):
    id: int
    name: str
    tag: str
    leader_id: int
    deputy_id: Optional[int] = None


class FactionInviteResponse(BaseModel):
    id: int
    faction_id: int
    faction_name: str
    faction_tag: str
    inviter_id: int
    inviter_username: str
    created_at: int

    @classmethod
    def from_invite(cls, inv) -> "FactionInviteResponse":
        return cls(
            id=inv.id,
            faction_id=inv.faction_id,
            faction_name=inv.faction.name if inv.faction else "?",
            faction_tag=inv.faction.tag if inv.faction else "?",
            inviter_id=inv.inviter_id,
            inviter_username=inv.inviter.username if inv.inviter else "?",
            created_at=inv.created_at,
        )


class FactionPanelResponse(BaseModel):
    """The current player's faction view. `faction` is None when unaffiliated, in which case the client
    shows the create form and any pending invites."""
    faction: Optional[FactionSummary] = None
    members: List[FactionMember] = []
    is_leader: bool = False
    # Whether the viewer may invite and kick: the leader, or the deputy of an NPC-led faction.
    can_manage: bool = False
    invites: List[FactionInviteResponse] = []


class FactionChatMessageResponse(BaseModel):
    id: int
    faction_id: int
    sender_id: Optional[int] = None
    sender_username: str
    text: str
    created_at: int

    @classmethod
    def from_msg(cls, msg) -> "FactionChatMessageResponse":
        return cls(
            id=msg.id,
            faction_id=msg.faction_id,
            sender_id=msg.sender_id,
            sender_username=msg.sender.username if msg.sender else "?",
            text=msg.text,
            created_at=msg.created_at,
        )


class FactionChatResponse(BaseModel):
    messages: List[FactionChatMessageResponse]
    count: int


class FactionChatSendRequest(BaseModel):
    text: str = Field(..., max_length=CHAT_MESSAGE_MAX_LENGTH)
