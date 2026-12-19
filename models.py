import json
from sqlalchemy import Column, BigInteger, Integer, Float, String, Boolean, Text, UniqueConstraint, ForeignKey, CheckConstraint, Index, text
from sqlalchemy.types import TypeDecorator
from sqlalchemy.orm import DeclarativeBase, relationship


class Base(DeclarativeBase):
    pass


class JsonList(TypeDecorator):
    impl = Text
    cache_ok = True

    def process_bind_param(self, value, dialect):
        return json.dumps(value if value is not None else [])

    def process_result_value(self, value, dialect):
        if value is None:
            return []
        return json.loads(value)


class Player(Base):
    __tablename__ = "players"
    __table_args__ = (
        UniqueConstraint("telegram_user_id", name="uq_players_telegram_user_id"),
        UniqueConstraint("username", name="uq_players_username"),
        # Usernames are unique regardless of case ("giangiui" is taken once "Giangiui" exists).
        Index("uq_players_username_lower", text("lower(username)"), unique=True),
        # One game account per identified IRC nick (IRC nicks are case-insensitive).
        Index("uq_players_irc_nick_lower", text("lower(irc_nick)"), unique=True),
    )

    id                = Column(BigInteger, primary_key=True, autoincrement=True)
    username          = Column(String(32), nullable=False)
    password_hash     = Column(String(255), nullable=True)
    telegram_user_id  = Column(BigInteger, nullable=True)
    telegram_username = Column(String(32), nullable=True)
    # The NickServ-identified IRC nick linked to this account (api/services/chat_link_service.py):
    # writing the trigger phrase in the IRC channel takes TheConquister37 for this player.
    irc_nick          = Column(String(32), nullable=True)
    is_owner          = Column(Boolean,    default=False)
    is_admin          = Column(Boolean,    default=False)
    # The faction this player belongs to, or NULL when unaffiliated. SET NULL on faction delete so a
    # disbanded faction leaves its members unaffiliated (the service also clears these explicitly).
    faction_id        = Column(BigInteger, ForeignKey("factions.id", name="fk_players_faction", ondelete="SET NULL"), nullable=True, index=True)
    debug_mode        = Column(Boolean,    default=False, nullable=False, server_default="false")
    ascension         = Column(Integer,    default=0,     nullable=False, server_default="0")
    combat_unlocked   = Column(Boolean,    default=False, nullable=False, server_default="false")
    # Chosen player color: a 1-based index into game.constants.PLAYER_COLORS. NULL = use the default
    # id-rotation color. Range is validated in the API (players endpoint) against the palette length.
    color_index       = Column(Integer,    nullable=True)
    faction           = relationship("Faction", foreign_keys=[faction_id])

    @property
    def faction_name(self):
        return self.faction.name if self.faction else None

    @property
    def faction_tag(self):
        return self.faction.tag if self.faction else None


class SpaceNode(Base):
    __tablename__ = "space_nodes"
    __table_args__ = (
        Index(
            "uq_space_nodes_nonempty_name",
            "name",
            unique=True,
            postgresql_where=text("name <> ''"),
        ),
        # Spatial range scans for collision-free new-node placement (_place_new_node bounding-box query
        # on x/y) instead of a full-table read per minted node.
        Index("ix_space_nodes_xy", "x", "y"),
    )

    id      = Column(BigInteger, primary_key=True, autoincrement=True)
    type    = Column(String(32),  nullable=False)   # "planet"
    name    = Column(String(32), nullable=False)
    # Stored map position. The layout was historically a pure function of the node id (spiral-arm disk),
    # but a random jitter occasionally dropped two nodes (near-)coincident. Positions are now persisted:
    # seeded from the arm formula (game/galaxy_layout.node_positions) then relaxed to a guaranteed minimum
    # separation (tools/relax_positions.py). NULL falls back to the formula (see load_node_positions).
    x       = Column(Float, nullable=True)
    y       = Column(Float, nullable=True)
    planet  = relationship("Planet", back_populates="node", uselist=False)


class NodeConnection(Base):
    __tablename__ = "node_connections"

    node_a_id = Column(BigInteger, ForeignKey("space_nodes.id", name="fk_node_conn_a", ondelete="CASCADE"), primary_key=True)
    node_b_id = Column(BigInteger, ForeignKey("space_nodes.id", name="fk_node_conn_b", ondelete="CASCADE"), primary_key=True)
    weight    = Column(BigInteger, nullable=False)


class Planet(Base):
    __tablename__ = "planets"
    __table_args__ = (
        # Registration repeatedly looks up the unclaimed neutral planets it can hand out
        # (owner_id IS NULL); a partial index keeps that lookup cheap as the claimed-planet
        # count grows.
        Index(
            "ix_planets_unassigned",
            "node_id",
            postgresql_where=text("owner_id IS NULL"),
        ),
    )

    id                = Column(BigInteger, primary_key=True, autoincrement=True)
    node_id           = Column(BigInteger, ForeignKey("space_nodes.id", name="fk_planet_node", ondelete="CASCADE"), unique=True, nullable=False)
    owner_id          = Column(BigInteger, ForeignKey("players.id", name="fk_planets_owner", ondelete="SET NULL"), nullable=True, index=True)
    start_atmosphere  = Column(Integer,    default=0)
    start_temperature = Column(Integer,    default=0)
    atmosphere        = Column(Integer,    default=0)
    temperature       = Column(Integer,    default=0)
    level             = Column(Integer,    default=0)
    grass             = Column(Integer,    default=0)
    plants            = Column(Integer,    default=0)
    trees             = Column(Integer,    default=0)
    herbivores        = Column(Integer,    default=0)
    carnivores        = Column(Integer,    default=0)
    last_mine_check   = Column(BigInteger, default=0)
    is_capital        = Column(Boolean,    default=False)
    # Owner-toggled safe zone: no ship-vs-ship attacks and no conquest at this planet's node, plus a
    # per-node public chat for ships present here. See api/services/planet_action_service.set_sanctuary.
    is_sanctuary      = Column(Boolean,    default=False, server_default="false", nullable=False)
    # When this planet's NPC defender ship was destroyed, so the tick re-seeds a fresh one after the
    # NPC's respawn_seconds. NULL = no respawn pending (defender alive, or never seeded).
    npc_defender_died_at = Column(BigInteger, nullable=True)
    grass_names       = Column(JsonList,   default=list)
    plant_names       = Column(JsonList,   default=list)
    tree_names        = Column(JsonList,   default=list)
    herbivore_names   = Column(JsonList,   default=list)
    carnivore_names   = Column(JsonList,   default=list)
    hue               = Column(Integer,    nullable=True)
    ball_color        = Column(String(16), nullable=False, server_default="red")
    owner             = relationship("Player", foreign_keys=[owner_id])
    node              = relationship("SpaceNode", back_populates="planet")


class GameState(Base):
    """Id-only stub of the former global-state table. Its last_doronzo_* columns were dropped with the
    Doronzo conquest leaderboard (migration 0055); the table is kept because earlier migrations (0017,
    0025) alter it unconditionally and must still run on a fresh database. Nothing reads or writes it."""
    __tablename__ = "game_state"

    id = Column(Integer, primary_key=True)


class ConquisterThrone(Base):
    """The TheConquister37 throne (single row, id = 1): which node is the special planet and which ship
    currently holds it, since when, earning which ball colour, and where it came from. holder_* are
    NULL while the throne is empty. See api/services/conquister_planet_service.py."""
    __tablename__ = "conquister_throne"

    id               = Column(Integer, primary_key=True)
    node_id          = Column(BigInteger, ForeignKey("space_nodes.id", name="fk_conquister_node", ondelete="SET NULL"), nullable=True)
    holder_ship_id   = Column(BigInteger, ForeignKey("ships.id", name="fk_conquister_ship", ondelete="SET NULL"), nullable=True)
    holder_player_id = Column(BigInteger, ForeignKey("players.id", name="fk_conquister_player", ondelete="SET NULL"), nullable=True)
    since            = Column(BigInteger, nullable=True)
    ball_color       = Column(String(16), nullable=True)
    # Where the holder came from (voyage start or jump origin): a kicked holder is sent back there.
    return_node_id   = Column(BigInteger, ForeignKey("space_nodes.id", name="fk_conquister_return_node", ondelete="SET NULL"), nullable=True)


class NPCPlayerState(Base):
    """Per-NPC operational state for the hostile NPC players (game/npc_players.py). One row per NPC,
    keyed by its stable `key`. Holds the offensive schedule so the tick can pace each NPC's raids
    independently and the cadence survives restarts."""
    __tablename__ = "npc_player_state"

    npc_player_key = Column(String(32), primary_key=True)
    # When this NPC's offensive last ran, so the tick schedules its next raid across restarts.
    # NULL / missing row = not yet run, so the first run fires immediately.
    last_offensive_at = Column(BigInteger, nullable=True)
    # Unused since NPC ships pay for their repairs like players (kept: columns are never dropped).
    wrecked_at = Column(BigInteger, nullable=True)
    # Whether the NPC is at work (its work_hours), so leaving and coming back are announced once.
    at_work = Column(Boolean, nullable=False, default=False, server_default=text("false"))


class Ship(Base):
    __tablename__  = "ships"
    __table_args__ = (UniqueConstraint("name", name="uq_ships_name"),)

    id                    = Column(BigInteger, primary_key=True, autoincrement=True)
    owner_id              = Column(BigInteger, ForeignKey("players.id", name="fk_ships_owner", ondelete="CASCADE"), nullable=False)
    name                  = Column(String(32), nullable=False)
    generator_id          = Column(BigInteger, ForeignKey("item_catalog.id", name="fk_ships_generator", ondelete="SET NULL"), nullable=True)
    battery_id            = Column(BigInteger, ForeignKey("item_catalog.id", name="fk_ships_battery",   ondelete="SET NULL"), nullable=True)
    energy                = Column(BigInteger, default=0)
    last_energy_check     = Column(BigInteger, default=0)
    engine_id             = Column(BigInteger, ForeignKey("item_catalog.id", name="fk_ships_engine", ondelete="SET NULL"), nullable=True)
    terraform_id          = Column(BigInteger, ForeignKey("item_catalog.id", name="fk_ships_terraform", ondelete="SET NULL"), nullable=True)
    weapon_id             = Column(BigInteger, ForeignKey("item_catalog.id", name="fk_ships_weapon", ondelete="SET NULL"), nullable=True)
    shields_id            = Column(BigInteger, ForeignKey("item_catalog.id", name="fk_ships_shields", ondelete="SET NULL"), nullable=True)
    sensors_id            = Column(BigInteger, ForeignKey("item_catalog.id", name="fk_ships_sensors", ondelete="SET NULL"), nullable=True)
    cloaking_id           = Column(BigInteger, ForeignKey("item_catalog.id", name="fk_ships_cloaking", ondelete="SET NULL"), nullable=True)
    level                 = Column(Integer,    default=1)
    hold                  = Column(BigInteger, default=10000)
    hull                  = Column(BigInteger, default=1000)
    hp                    = Column(BigInteger, default=1000)
    current_node_id       = Column(BigInteger, ForeignKey("space_nodes.id", name="fk_ships_current_node", ondelete="SET NULL"), nullable=True)
    destination_node_id   = Column(BigInteger, ForeignKey("space_nodes.id", name="fk_ships_dest_node", ondelete="SET NULL"), nullable=True)
    next_hop_node_id      = Column(BigInteger, ForeignKey("space_nodes.id", name="fk_ships_next_hop", ondelete="SET NULL"), nullable=True)
    # Ship movement timestamps, in conceptual order along a journey:
    # journey start → current-arc start → current-arc end → journey end → mid-arc pause.
    initial_departure_epoch_seconds = Column(BigInteger, default=0)
    departure_epoch_seconds         = Column(BigInteger, default=0)
    arrival_epoch_seconds           = Column(BigInteger, default=0)
    final_arrival_epoch_seconds     = Column(BigInteger, default=0)
    paused_epoch_seconds            = Column(BigInteger, default=0)
    # Waypoint jump (UO-style recall): the ship sits docked while a jump charges, then teleports.
    # jump_ready_epoch_seconds == 0 means no jump is charging; jump_cooldown_until gates the next jump.
    jump_target_node_id      = Column(BigInteger, ForeignKey("space_nodes.id", name="fk_ships_jump_target", ondelete="SET NULL"), nullable=True)
    # Where the ship was docked when its current/last voyage began (set by move_ship); TheConquister37
    # sends a holder driven out of the throne back there.
    voyage_origin_node_id    = Column(BigInteger, ForeignKey("space_nodes.id", name="fk_ships_voyage_origin", ondelete="SET NULL"), nullable=True)
    jump_ready_epoch_seconds = Column(BigInteger, nullable=False, default=0, server_default=text("0"))
    jump_cooldown_until      = Column(BigInteger, nullable=False, default=0, server_default=text("0"))
    # Unused: the clock of the former attack stamina (removed). Kept since migrations never drop columns.
    attack_recharged_at      = Column(BigInteger, nullable=False, default=0, server_default=text("0"))
    stance                = Column(String(32), nullable=False, server_default="defensive")
    owner                 = relationship("Player",    foreign_keys=[owner_id])
    current_node          = relationship("SpaceNode", foreign_keys=[current_node_id])
    destination_node      = relationship("SpaceNode", foreign_keys=[destination_node_id])
    next_hop_node         = relationship("SpaceNode", foreign_keys=[next_hop_node_id])
    generator             = relationship("ItemCatalog", foreign_keys=[generator_id])
    battery               = relationship("ItemCatalog", foreign_keys=[battery_id])
    engine                = relationship("ItemCatalog", foreign_keys=[engine_id])
    terraform             = relationship("ItemCatalog", foreign_keys=[terraform_id])
    weapon                = relationship("ItemCatalog", foreign_keys=[weapon_id])
    shields               = relationship("ItemCatalog", foreign_keys=[shields_id])
    sensors               = relationship("ItemCatalog", foreign_keys=[sensors_id])
    cloaking              = relationship("ItemCatalog", foreign_keys=[cloaking_id])
    jump_target_node      = relationship("SpaceNode", foreign_keys=[jump_target_node_id])


class ItemCatalog(Base):
    __tablename__ = "item_catalog"
    __table_args__ = (
        UniqueConstraint("name", name="uq_items_name"),
        CheckConstraint(
            "(type != 'balls_red'    OR name = 'Red Ball \U0001f534') "
            "AND (type != 'balls_yellow' OR name = 'Yellow Ball \U0001f7e1') "
            "AND (type != 'balls_orange' OR name = 'Orange Ball \U0001f7e0') "
            "AND (type != 'balls_blue'   OR name = 'Blue Ball \U0001f535') "
            "AND (type != 'balls_green'  OR name = 'Green Ball \U0001f7e2') "
            "AND (type != 'balls_purple' OR name = 'Purple Ball \U0001f7e3') "
            "AND (type != 'balls_gray'   OR name = 'Gray Ball \U0001f518') "
            "AND (type != 'balls_brown'  OR name = 'Brown Ball \U0001f7e4') "
            "AND (type != 'balls_white'  OR name = 'White Ball ⚪') "
            "AND (type != 'balls_black'  OR name = 'Black Ball ⚫')",
            name="chk_items_singleton_names",
        ),
    )

    id        = Column(BigInteger, primary_key=True, autoincrement=True)
    type      = Column(String(32))
    ship_slot = Column(String(32))
    name      = Column(String(32))
    bonus        = Column(BigInteger, default=0)
    cost         = Column(BigInteger, default=0)
    usable       = Column(Boolean, nullable=False, server_default="false")
    owner_id  = Column(BigInteger, ForeignKey("players.id", name="fk_items_owner", ondelete="SET NULL"), nullable=True)
    owner     = relationship("Player", foreign_keys=[owner_id])


class Item(Base):
    """A possession: a stack of a catalog type (fungibles) or a single physical
    object (modules), with its location and per-instance state. Replaces the old
    ship_items / planet_items / space_depots join tables."""
    __tablename__ = "items"
    id            = Column(BigInteger, primary_key=True, autoincrement=True)
    catalog_id    = Column(BigInteger, ForeignKey("item_catalog.id", name="fk_items_catalog", ondelete="CASCADE"), nullable=False)
    owner_id      = Column(BigInteger, ForeignKey("players.id", name="fk_items_player", ondelete="SET NULL"), nullable=True)
    # Location: exactly one context is set (hold of ship/planet/node, or equipped).
    ship_id          = Column(BigInteger, ForeignKey("ships.id", name="fk_items_in_ship", ondelete="CASCADE"), nullable=True)
    planet_id        = Column(BigInteger, ForeignKey("planets.id", name="fk_items_in_planet", ondelete="CASCADE"), nullable=True)
    node_id          = Column(BigInteger, ForeignKey("space_nodes.id", name="fk_items_in_node", ondelete="CASCADE"), nullable=True)
    equipped_ship_id = Column(BigInteger, ForeignKey("ships.id", name="fk_items_eq_ship", ondelete="CASCADE"), nullable=True)
    equipped_slot    = Column(String(32), nullable=True)
    quantity      = Column(BigInteger, default=1)
    stored_energy = Column(BigInteger, default=0)
    catalog       = relationship("ItemCatalog", foreign_keys=[catalog_id])


class Notification(Base):
    __tablename__ = "notifications"

    id         = Column(BigInteger, primary_key=True, autoincrement=True)
    player_id  = Column(BigInteger, ForeignKey("players.id", name="fk_notifications_player", ondelete="CASCADE"), nullable=False)
    text       = Column(Text, nullable=False)
    read       = Column(Boolean, default=False)
    created_at = Column(BigInteger, nullable=False)


class Event(Base):
    """Funnel/analytics events. First-occurrence-only per player: the
    (player_id, event_type) unique constraint plus ON CONFLICT DO NOTHING
    in repositories/events.py keeps exactly one row per player per step."""
    __tablename__ = "events"
    __table_args__ = (
        UniqueConstraint("player_id", "event_type", name="uq_events_player_type"),
        Index("ix_events_event_type", "event_type"),
    )

    id         = Column(BigInteger, primary_key=True, autoincrement=True)
    player_id  = Column(BigInteger, ForeignKey("players.id", name="fk_events_player", ondelete="CASCADE"), nullable=False)
    event_type = Column(String(64), nullable=False)
    data       = Column(Text, nullable=True)   # optional JSON payload, reserved for later
    created_at = Column(BigInteger, nullable=False)


class DirectMessage(Base):
    __tablename__ = "direct_messages"

    id           = Column(BigInteger, primary_key=True, autoincrement=True)
    sender_id    = Column(BigInteger, ForeignKey("players.id", name="fk_dm_sender",    ondelete="CASCADE"), nullable=False, index=True)
    recipient_id = Column(BigInteger, ForeignKey("players.id", name="fk_dm_recipient", ondelete="CASCADE"), nullable=False, index=True)
    text         = Column(Text, nullable=False)
    created_at   = Column(BigInteger, nullable=False)
    sender       = relationship("Player", foreign_keys=[sender_id])
    recipient    = relationship("Player", foreign_keys=[recipient_id])


class PlanetChatMessage(Base):
    """A public planet-chat message scoped to a planet's space node (a chat room offered on sanctuary
    planets). Keyed by node_id (the room) instead of a recipient; only ships present at the node read/post
    it. NOTE: the physical table keeps its original name `sanctuary_messages` (renaming it would need a
    data migration); only the code names use 'planet chat'."""
    __tablename__ = "sanctuary_messages"

    id         = Column(BigInteger, primary_key=True, autoincrement=True)
    node_id    = Column(BigInteger, ForeignKey("space_nodes.id", name="fk_sanctmsg_node",   ondelete="CASCADE"), nullable=False, index=True)
    # NULL for messages bridged in from Telegram (no player author); then external_name holds the display name.
    sender_id  = Column(BigInteger, ForeignKey("players.id",     name="fk_sanctmsg_sender", ondelete="CASCADE"), nullable=True, index=True)
    external_name = Column(String(64), nullable=True)
    text       = Column(Text, nullable=False)
    created_at = Column(BigInteger, nullable=False)
    sender     = relationship("Player", foreign_keys=[sender_id])


class Faction(Base):
    """A player-formed group: a unique name plus a unique short tag/abbreviation shown after member
    ship names on the map. One member is the leader (Faction.leader_id), who can invite, kick, transfer
    leadership and disband. Membership lives on Player.faction_id. A faction led by an NPC (which never
    acts) has a human deputy (deputy_id) who can invite and kick in its place."""
    __tablename__ = "factions"
    __table_args__ = (
        UniqueConstraint("name", name="uq_factions_name"),
        UniqueConstraint("tag", name="uq_factions_tag"),
    )

    id         = Column(BigInteger, primary_key=True, autoincrement=True)
    name       = Column(String(32), nullable=False)
    tag        = Column(String(5),  nullable=False)   # 1–5 chars, stored upper-cased; the map suffix
    leader_id  = Column(BigInteger, ForeignKey("players.id", name="fk_factions_leader", ondelete="CASCADE"), nullable=False, index=True)
    created_at = Column(BigInteger, nullable=False)
    deputy_id  = Column(BigInteger, ForeignKey("players.id", name="fk_factions_deputy", ondelete="SET NULL"), nullable=True)
    leader     = relationship("Player", foreign_keys=[leader_id])


class ChatLinkRequest(Base):
    """A pending request, made from a chat ("/link <username>" on Telegram, "!link <username>" on IRC), to
    link that chat account to a game account; the player confirms or declines it in the game. Expires
    after CHAT_LINK_REQUEST_TTL. See api/services/chat_link_service.py."""
    __tablename__ = "chat_link_requests"

    id               = Column(BigInteger, primary_key=True, autoincrement=True)
    player_id        = Column(BigInteger, ForeignKey("players.id", name="fk_chat_link_requests_player", ondelete="CASCADE"), nullable=False, index=True)
    kind             = Column(String(16), nullable=False)   # "telegram" | "irc"
    telegram_user_id = Column(BigInteger, nullable=True)
    handle           = Column(String(32), nullable=True)    # Telegram @username or the IRC nick
    created_at       = Column(BigInteger, nullable=False)


class FactionInvite(Base):
    """A pending invitation for a player to join a faction (invite-only membership). The invitee accepts
    or declines; one row per (faction, invitee). Cleared on accept/decline and on faction disband."""
    __tablename__ = "faction_invites"
    __table_args__ = (
        UniqueConstraint("faction_id", "invitee_id", name="uq_faction_invites_faction_invitee"),
    )

    id         = Column(BigInteger, primary_key=True, autoincrement=True)
    faction_id = Column(BigInteger, ForeignKey("factions.id", name="fk_faction_invites_faction", ondelete="CASCADE"), nullable=False, index=True)
    inviter_id = Column(BigInteger, ForeignKey("players.id",  name="fk_faction_invites_inviter", ondelete="CASCADE"), nullable=False)
    invitee_id = Column(BigInteger, ForeignKey("players.id",  name="fk_faction_invites_invitee", ondelete="CASCADE"), nullable=False, index=True)
    created_at = Column(BigInteger, nullable=False)
    faction    = relationship("Faction", foreign_keys=[faction_id])
    inviter    = relationship("Player",  foreign_keys=[inviter_id])
    invitee    = relationship("Player",  foreign_keys=[invitee_id])


class Quote(Base):
    """A flavor quote: appended to every announcement and served by GET /api/quote. Added from the chats
    with /addquote (api/services/quote_service.py); seeded once from api/services/announcer_quotes.json.
    Listed in id order, the numbers /quotes shows and /delquote takes."""
    __tablename__ = "quotes"
    # Unique on md5(text), not on text: a quote can be longer than a btree key allows (~2.7 KB).
    __table_args__ = (
        Index("uq_quotes_text_md5", text("md5(text)"), unique=True),
    )

    id         = Column(BigInteger, primary_key=True, autoincrement=True)
    text       = Column(Text, nullable=False)   # unique through uq_quotes_text_md5 (see __table_args__)
    author_id  = Column(BigInteger, ForeignKey("players.id", name="fk_quotes_author", ondelete="SET NULL"), nullable=True)
    created_at = Column(BigInteger, nullable=False)


class FactionBan(Base):
    """A player who left (or was kicked from) an NPC-led faction and may never rejoin it: invites to
    them are refused. One row per (faction, player)."""
    __tablename__ = "faction_bans"
    __table_args__ = (
        UniqueConstraint("faction_id", "player_id", name="uq_faction_bans_faction_player"),
    )

    id         = Column(BigInteger, primary_key=True, autoincrement=True)
    faction_id = Column(BigInteger, ForeignKey("factions.id", name="fk_faction_bans_faction", ondelete="CASCADE"), nullable=False, index=True)
    player_id  = Column(BigInteger, ForeignKey("players.id",  name="fk_faction_bans_player",  ondelete="CASCADE"), nullable=False, index=True)
    created_at = Column(BigInteger, nullable=False)


class FactionChatMessage(Base):
    """A faction's private group-chat message, scoped to a faction (a chat room only members read/post).
    Modeled on PlanetChatMessage but keyed by faction_id instead of a node."""
    __tablename__ = "faction_chat_messages"

    id         = Column(BigInteger, primary_key=True, autoincrement=True)
    faction_id = Column(BigInteger, ForeignKey("factions.id", name="fk_factionmsg_faction", ondelete="CASCADE"), nullable=False, index=True)
    sender_id  = Column(BigInteger, ForeignKey("players.id",  name="fk_factionmsg_sender",  ondelete="CASCADE"), nullable=True, index=True)
    text       = Column(Text, nullable=False)
    created_at = Column(BigInteger, nullable=False)
    sender     = relationship("Player", foreign_keys=[sender_id])


class PlayerNpcRelationship(Base):
    """A player's standing with one hostile NPC. The stored `value` is the base standing (it starts
    at the NPC's base_relationship and is lowered by the player's hostile acts); the effective
    standing folds in ascension at read time (game/relationships.py). A missing row means "still at
    the NPC's base", so no seeding is needed. `npc_id` is the NPC's (negative) players.id."""
    __tablename__ = "player_npc_relationships"
    __table_args__ = (
        UniqueConstraint("player_id", "npc_id", name="uq_player_npc_rel"),
        Index("ix_player_npc_rel_npc", "npc_id"),
    )

    id         = Column(BigInteger, primary_key=True, autoincrement=True)
    player_id  = Column(BigInteger, ForeignKey("players.id", name="fk_player_npc_rel_player", ondelete="CASCADE"), nullable=False)
    npc_id     = Column(BigInteger, ForeignKey("players.id", name="fk_player_npc_rel_npc",    ondelete="CASCADE"), nullable=False)
    value      = Column(Integer, nullable=False)
    updated_at = Column(BigInteger, nullable=False)


class FcmToken(Base):
    __tablename__ = "fcm_tokens"

    id         = Column(BigInteger, primary_key=True, autoincrement=True)
    player_id  = Column(BigInteger, ForeignKey("players.id", name="fk_fcm_tokens_player", ondelete="CASCADE"), nullable=False)
    token      = Column(String(512), nullable=False, unique=True)
    created_at = Column(BigInteger, nullable=False)


class Title(Base):
    """A catalog entry: a distinct title (by text) that the game owner can award to players. The same
    title is shared across everyone who holds it (assignments live in player_titles)."""
    __tablename__ = "titles"

    id         = Column(BigInteger, primary_key=True, autoincrement=True)
    text       = Column(String(255), nullable=False, unique=True)  # unique → "choose or create" dedupes by text
    created_at = Column(BigInteger, nullable=False)                # when the title was created in the catalog


class PlayerTitle(Base):
    """A player holding a catalog title (many-to-many). One row per (player, title); obtained_at is the
    date that player earned it."""
    __tablename__ = "player_titles"
    __table_args__ = (
        UniqueConstraint("player_id", "title_id", name="uq_player_titles"),
    )

    id          = Column(BigInteger, primary_key=True, autoincrement=True)
    player_id   = Column(BigInteger, ForeignKey("players.id", name="fk_player_titles_player", ondelete="CASCADE"), nullable=False, index=True)
    title_id    = Column(BigInteger, ForeignKey("titles.id",  name="fk_player_titles_title",  ondelete="CASCADE"), nullable=False, index=True)
    obtained_at = Column(BigInteger, nullable=False)
    title       = relationship("Title", foreign_keys=[title_id])


class Waypoint(Base):
    """A player-saved jump destination (sci-fi take on Ultima Online runes). One row per (player, node);
    a ship can Jump to any of its owner's waypoints. Waypoints are shown by their node's planet name —
    there is no custom name. The 'Home' (player capital) and the game owner's capital are surfaced as
    virtual defaults by the service and are NOT stored here."""
    __tablename__ = "waypoints"
    __table_args__ = (
        UniqueConstraint("player_id", "node_id", name="uq_waypoints_player_node"),
    )

    id         = Column(BigInteger, primary_key=True, autoincrement=True)
    player_id  = Column(BigInteger, ForeignKey("players.id",     name="fk_waypoints_player", ondelete="CASCADE"), nullable=False, index=True)
    node_id    = Column(BigInteger, ForeignKey("space_nodes.id", name="fk_waypoints_node",   ondelete="CASCADE"), nullable=False, index=True)
    created_at = Column(BigInteger, nullable=False)
    node       = relationship("SpaceNode", foreign_keys=[node_id])


class ExternalTerminal(Base):
    """A usable 'terminal' catalog item bound to a player-built external service. The terminal's `token`
    is the shared secret the creator hands to their service so it can poll the game's terminal web API
    (read player input, post replies). One terminal per catalog item."""
    __tablename__ = "external_terminals"
    __table_args__ = (
        UniqueConstraint("catalog_id", name="uq_external_terminals_catalog"),
        UniqueConstraint("token", name="uq_external_terminals_token"),
    )

    id         = Column(BigInteger, primary_key=True, autoincrement=True)
    catalog_id = Column(BigInteger, ForeignKey("item_catalog.id", name="fk_terminal_catalog", ondelete="CASCADE"), nullable=False)
    owner_id   = Column(BigInteger, ForeignKey("players.id",      name="fk_terminal_owner",   ondelete="SET NULL"), nullable=True)
    token      = Column(String(64), nullable=False)
    created_at = Column(BigInteger, nullable=False)
    catalog    = relationship("ItemCatalog", foreign_keys=[catalog_id])


class TerminalSession(Base):
    """One conversation between a player and a terminal's external service. A player reuses a single open
    session per terminal (the unique (terminal_id, player_id)). `session_token` keys the player-facing
    polling URL and identifies the session to the external service."""
    __tablename__ = "terminal_sessions"
    __table_args__ = (
        UniqueConstraint("terminal_id", "player_id", name="uq_terminal_sessions_terminal_player"),
        UniqueConstraint("session_token", name="uq_terminal_sessions_token"),
    )

    id             = Column(BigInteger, primary_key=True, autoincrement=True)
    terminal_id    = Column(BigInteger, ForeignKey("external_terminals.id", name="fk_session_terminal", ondelete="CASCADE"), nullable=False, index=True)
    player_id      = Column(BigInteger, ForeignKey("players.id",            name="fk_session_player",   ondelete="CASCADE"), nullable=False, index=True)
    session_token  = Column(String(64), nullable=False)
    created_at     = Column(BigInteger, nullable=False)
    last_active_at = Column(BigInteger, nullable=False)
    terminal       = relationship("ExternalTerminal", foreign_keys=[terminal_id])


class TerminalMessage(Base):
    """A single line in a terminal session. `direction` is 'in' (player -> external service) or 'out'
    (external service -> player). The autoincrement `id` doubles as the poll cursor for both sides."""
    __tablename__ = "terminal_messages"
    __table_args__ = (
        Index("ix_terminal_messages_session", "session_id", "id"),
    )

    id         = Column(BigInteger, primary_key=True, autoincrement=True)
    session_id = Column(BigInteger, ForeignKey("terminal_sessions.id", name="fk_termmsg_session", ondelete="CASCADE"), nullable=False)
    direction  = Column(String(3), nullable=False)
    text       = Column(Text, nullable=False)
    created_at = Column(BigInteger, nullable=False)
