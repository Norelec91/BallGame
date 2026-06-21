"""Faction game-rule logic: creation, invite-only membership, leadership and disband. Endpoints stay
thin and serialize the returned schemas; rule violations raise HTTPException."""
from fastapi import HTTPException, status

from api.schemas.faction import (
    FactionInviteResponse,
    FactionMember,
    FactionPanelResponse,
    FactionSummary,
)
from api.schemas.limits import FACTION_NAME_MAX_LENGTH, FACTION_TAG_MAX_LENGTH
from api.services.after_commit import publish_after_commit
from game.npc_players import is_reserved_planet_name
from models import Faction, FactionChatMessage, Player
from repositories.factions import (
    add_invite,
    count_members,
    create_faction,
    delete_invites_for_faction,
    delete_invites_for_player,
    get_faction_by_id,
    get_faction_by_name,
    get_faction_by_tag,
    get_invite,
    get_invite_by_id,
    get_invites_for_player,
    get_members,
)
from repositories.notifications import add_notification
from repositories.players import player_by_id


def _faction_summary(faction: Faction) -> FactionSummary:
    return FactionSummary(id=faction.id, name=faction.name, tag=faction.tag, leader_id=faction.leader_id)


def _members(db, faction: Faction) -> list[FactionMember]:
    return [
        FactionMember(id=m.id, username=m.username, is_leader=(m.id == faction.leader_id))
        for m in get_members(db, faction.id)
    ]


def get_panel(db, player: Player) -> FactionPanelResponse:
    """The current player's faction view: their faction + members when affiliated, otherwise the
    pending invites they can accept."""
    if player.faction_id:
        faction = get_faction_by_id(db, player.faction_id)
        if faction is not None:
            return FactionPanelResponse(
                faction=_faction_summary(faction),
                members=_members(db, faction),
                is_leader=(faction.leader_id == player.id),
            )
    invites = [FactionInviteResponse.from_invite(i) for i in get_invites_for_player(db, player.id)]
    return FactionPanelResponse(faction=None, members=[], is_leader=False, invites=invites)


def create(db, player: Player, name: str, tag: str) -> FactionPanelResponse:
    if player.faction_id:
        raise HTTPException(status.HTTP_409_CONFLICT, "You are already in a faction")

    name = (name or "").strip()
    if not name:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Faction name is required")
    if len(name) > FACTION_NAME_MAX_LENGTH:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, f"Faction name must be {FACTION_NAME_MAX_LENGTH} characters or fewer")
    if is_reserved_planet_name(name):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, f"Name '{name}' is reserved")
    if get_faction_by_name(db, name) is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "Faction name already taken")

    tag = (tag or "").strip().upper()
    if not tag:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Faction tag is required")
    if len(tag) > FACTION_TAG_MAX_LENGTH:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, f"Faction tag must be {FACTION_TAG_MAX_LENGTH} characters or fewer")
    if get_faction_by_tag(db, tag) is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "Faction tag already taken")

    faction = create_faction(db, name, tag, player.id)
    db.flush()
    player.faction_id = faction.id
    # Joining clears any invites the new member still had pending elsewhere.
    delete_invites_for_player(db, player.id)
    db.flush()
    return get_panel(db, player)


def _leader_faction_or_403(db, player: Player) -> Faction:
    if not player.faction_id:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "You are not in a faction")
    faction = get_faction_by_id(db, player.faction_id)
    if faction is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Faction not found")
    if faction.leader_id != player.id:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only the faction leader can do this")
    return faction


def invite(db, player: Player, invitee_id: int) -> None:
    faction = _leader_faction_or_403(db, player)
    if invitee_id == player.id:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "You cannot invite yourself")
    invitee = player_by_id(db, invitee_id)
    if invitee is None or invitee.id < 0:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Player not found")
    if invitee.faction_id == faction.id:
        raise HTTPException(status.HTTP_409_CONFLICT, "Player is already in your faction")
    if invitee.faction_id:
        raise HTTPException(status.HTTP_409_CONFLICT, "Player is already in another faction")
    if get_invite(db, faction.id, invitee.id) is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "Player already has a pending invite")

    inv = add_invite(db, faction.id, player.id, invitee.id)
    db.flush()
    payload = FactionInviteResponse.from_invite(inv).model_dump()
    publish_after_commit(db, invitee.id, "faction_invite", payload)
    add_notification(
        db, invitee.id,
        f"{player.username} invited you to the faction {faction.name} [{faction.tag}]",
        push=True, toast=True,
    )


def accept_invite(db, player: Player, invite_id: int) -> FactionPanelResponse:
    inv = get_invite_by_id(db, invite_id)
    if inv is None or inv.invitee_id != player.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Invite not found")
    if player.faction_id:
        raise HTTPException(status.HTTP_409_CONFLICT, "You are already in a faction")
    faction = get_faction_by_id(db, inv.faction_id)
    if faction is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Faction no longer exists")

    player.faction_id = faction.id
    delete_invites_for_player(db, player.id)   # accepting clears every other pending invite too
    db.flush()
    # Tell the leader (and existing members) someone joined, via the faction chat channel resync is
    # implicit; a direct notification keeps it simple.
    add_notification(db, faction.leader_id, f"{player.username} joined your faction", push=True, toast=True)
    return get_panel(db, player)


def decline_invite(db, player: Player, invite_id: int) -> None:
    inv = get_invite_by_id(db, invite_id)
    if inv is None or inv.invitee_id != player.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Invite not found")
    db.delete(inv)
    db.flush()


def transfer_leadership(db, player: Player, new_leader_id: int) -> FactionPanelResponse:
    faction = _leader_faction_or_403(db, player)
    if new_leader_id == player.id:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "You are already the leader")
    new_leader = player_by_id(db, new_leader_id)
    if new_leader is None or new_leader.faction_id != faction.id:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "New leader must be a member of the faction")
    faction.leader_id = new_leader.id
    db.flush()
    add_notification(db, new_leader.id, f"You are now the leader of {faction.name}", push=True, toast=True)
    return get_panel(db, player)


def leave(db, player: Player) -> FactionPanelResponse:
    if not player.faction_id:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "You are not in a faction")
    faction = get_faction_by_id(db, player.faction_id)
    if faction is not None and faction.leader_id == player.id:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Transfer leadership or disband the faction before leaving",
        )
    player.faction_id = None
    db.flush()
    return get_panel(db, player)


def kick(db, player: Player, member_id: int) -> FactionPanelResponse:
    faction = _leader_faction_or_403(db, player)
    if member_id == player.id:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "You cannot kick yourself")
    member = player_by_id(db, member_id)
    if member is None or member.faction_id != faction.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Member not found in your faction")
    member.faction_id = None
    db.flush()
    add_notification(db, member.id, f"You were removed from the faction {faction.name}", push=True, toast=True)
    return get_panel(db, player)


def disband(db, player: Player) -> None:
    faction = _leader_faction_or_403(db, player)
    members = get_members(db, faction.id)
    delete_invites_for_faction(db, faction.id)
    db.query(FactionChatMessage).filter(FactionChatMessage.faction_id == faction.id).delete(synchronize_session=False)
    for member in members:
        member.faction_id = None
        if member.id != player.id:
            add_notification(db, member.id, f"The faction {faction.name} was disbanded", push=True, toast=True)
    db.flush()
    db.delete(faction)
    db.flush()
