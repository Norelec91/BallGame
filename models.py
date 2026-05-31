import json
from sqlalchemy import Column, BigInteger, Integer, String, Boolean, Text, UniqueConstraint, ForeignKey, CheckConstraint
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
        UniqueConstraint("email", name="uq_players_email"),
    )

    id                = Column(BigInteger, primary_key=True, autoincrement=True)
    username          = Column(String(64), nullable=False)
    email             = Column(String(255), nullable=True)
    password_hash     = Column(String(255), nullable=True)
    telegram_user_id  = Column(BigInteger, nullable=True)
    telegram_username = Column(String(64), nullable=True)
    is_owner          = Column(Boolean,    default=False)
    is_admin          = Column(Boolean,    default=False)
    debug_mode        = Column(Boolean,    default=False, nullable=False, server_default="false")
    ascension         = Column(Integer,    default=0,     nullable=False, server_default="0")


class SpaceNode(Base):
    __tablename__ = "space_nodes"

    id     = Column(BigInteger, primary_key=True, autoincrement=True)
    type   = Column(String(32),  nullable=False)   # "planet" | "asteroid" | "station"
    x      = Column(BigInteger,  nullable=False)
    y      = Column(BigInteger,  nullable=False)
    z      = Column(BigInteger,  nullable=False)
    name   = Column(String(128), nullable=False)
    planet = relationship("Planet", back_populates="node", uselist=False)


class NodeConnection(Base):
    __tablename__ = "node_connections"

    node_a_id = Column(BigInteger, ForeignKey("space_nodes.id", name="fk_node_conn_a", ondelete="CASCADE"), primary_key=True)
    node_b_id = Column(BigInteger, ForeignKey("space_nodes.id", name="fk_node_conn_b", ondelete="CASCADE"), primary_key=True)
    weight    = Column(BigInteger, nullable=False)


class Planet(Base):
    __tablename__ = "planets"

    id                = Column(BigInteger, primary_key=True, autoincrement=True)
    node_id           = Column(BigInteger, ForeignKey("space_nodes.id", name="fk_planet_node", ondelete="CASCADE"), unique=True, nullable=False)
    owner_id          = Column(BigInteger, ForeignKey("players.id", name="fk_planets_owner", ondelete="SET NULL"), nullable=True)
    start_atmosphere  = Column(Integer,    default=0)
    start_temperature = Column(Integer,    default=0)
    atmosphere        = Column(Integer,    default=0)
    temperature       = Column(Integer,    default=0)
    level             = Column(Integer,    default=0)
    stability         = Column(Integer,    default=0)
    grass             = Column(Integer,    default=0)
    plants            = Column(Integer,    default=0)
    trees             = Column(Integer,    default=0)
    herbivores        = Column(Integer,    default=0)
    carnivores        = Column(Integer,    default=0)
    last_mine_check   = Column(BigInteger, default=0)
    is_capital        = Column(Boolean,    default=False)
    last_decay_check  = Column(BigInteger, default=0)
    grass_names       = Column(JsonList,   default=list)
    plant_names       = Column(JsonList,   default=list)
    tree_names        = Column(JsonList,   default=list)
    herbivore_names   = Column(JsonList,   default=list)
    carnivore_names   = Column(JsonList,   default=list)
    hue               = Column(Integer,    nullable=True)
    hue2              = Column(Integer,    nullable=True)
    hue3              = Column(Integer,    nullable=True)
    ball_color        = Column(String(16), nullable=False, server_default="red")
    owner             = relationship("Player", foreign_keys=[owner_id])
    node              = relationship("SpaceNode", back_populates="planet")


class Ship(Base):
    __tablename__  = "ships"
    __table_args__ = (UniqueConstraint("name", name="uq_ships_name"),)

    id                    = Column(BigInteger, primary_key=True, autoincrement=True)
    owner_id              = Column(BigInteger, ForeignKey("players.id", name="fk_ships_owner", ondelete="CASCADE"), nullable=False)
    name                  = Column(String(128), nullable=False)
    generator_id          = Column(BigInteger, ForeignKey("items.id", name="fk_ships_generator", ondelete="SET NULL"), nullable=True)
    battery_id            = Column(BigInteger, ForeignKey("items.id", name="fk_ships_battery",   ondelete="SET NULL"), nullable=True)
    energy                = Column(BigInteger, default=0)
    last_energy_check     = Column(BigInteger, default=0)
    engine_id             = Column(BigInteger, ForeignKey("items.id", name="fk_ships_engine", ondelete="SET NULL"), nullable=True)
    terraform_id          = Column(BigInteger, ForeignKey("items.id", name="fk_ships_terraform", ondelete="SET NULL"), nullable=True)
    weapon_id             = Column(BigInteger, ForeignKey("items.id", name="fk_ships_weapon", ondelete="SET NULL"), nullable=True)
    shields_id            = Column(BigInteger, ForeignKey("items.id", name="fk_ships_shields", ondelete="SET NULL"), nullable=True)
    sensors_id            = Column(BigInteger, ForeignKey("items.id", name="fk_ships_sensors", ondelete="SET NULL"), nullable=True)
    cloaking_id           = Column(BigInteger, ForeignKey("items.id", name="fk_ships_cloaking", ondelete="SET NULL"), nullable=True)
    level                 = Column(Integer,    default=1)
    hold                  = Column(BigInteger, default=10000)
    hull                  = Column(BigInteger, default=1000)
    hp                    = Column(BigInteger, default=1000)
    current_node_id       = Column(BigInteger, ForeignKey("space_nodes.id", name="fk_ships_current_node", ondelete="SET NULL"), nullable=True)
    destination_node_id   = Column(BigInteger, ForeignKey("space_nodes.id", name="fk_ships_dest_node", ondelete="SET NULL"), nullable=True)
    next_hop_node_id      = Column(BigInteger, ForeignKey("space_nodes.id", name="fk_ships_next_hop", ondelete="SET NULL"), nullable=True)
    arrival_epoch_seconds       = Column(BigInteger, default=0)
    departure_epoch_seconds     = Column(BigInteger, default=0)
    final_arrival_epoch_seconds = Column(BigInteger, default=0)
    last_regen_check        = Column(BigInteger, default=0)
    last_move_check       = Column(BigInteger, default=0)
    stance                = Column(String(32), nullable=False, server_default="neutral")
    owner                 = relationship("Player",    foreign_keys=[owner_id])
    current_node          = relationship("SpaceNode", foreign_keys=[current_node_id])
    destination_node      = relationship("SpaceNode", foreign_keys=[destination_node_id])
    next_hop_node         = relationship("SpaceNode", foreign_keys=[next_hop_node_id])
    generator             = relationship("Item", foreign_keys=[generator_id])
    battery               = relationship("Item", foreign_keys=[battery_id])
    engine                = relationship("Item", foreign_keys=[engine_id])
    terraform             = relationship("Item", foreign_keys=[terraform_id])
    weapon                = relationship("Item", foreign_keys=[weapon_id])
    shields               = relationship("Item", foreign_keys=[shields_id])
    sensors               = relationship("Item", foreign_keys=[sensors_id])
    cloaking              = relationship("Item", foreign_keys=[cloaking_id])


class Item(Base):
    __tablename__ = "items"
    __table_args__ = (
        UniqueConstraint("name", name="uq_items_name"),
        CheckConstraint(
            "(type != 'balls_red'    OR name = 'Red Ball \U0001f534') "
            "AND (type != 'balls_yellow' OR name = 'Yellow Ball \U0001f7e1') "
            "AND (type != 'balls_orange' OR name = 'Orange Ball \U0001f7e0') "
            "AND (type != 'balls_blue'   OR name = 'Blue Ball \U0001f535') "
            "AND (type != 'balls_green'  OR name = 'Green Ball \U0001f7e2') "
            "AND (type != 'balls_purple' OR name = 'Purple Ball \U0001f7e3')",
            name="chk_items_singleton_names",
        ),
    )

    id        = Column(BigInteger, primary_key=True, autoincrement=True)
    type      = Column(String(32))
    ship_slot = Column(String(32))
    name      = Column(String(128))
    bonus        = Column(BigInteger, default=0)
    bonus_yellow = Column(BigInteger, default=0, server_default="0")
    bonus_orange = Column(BigInteger, default=0, server_default="0")
    bonus_blue   = Column(BigInteger, default=0, server_default="0")
    bonus_green  = Column(BigInteger, default=0, server_default="0")
    exceptional  = Column(Boolean, default=False, server_default="false")
    cost         = Column(BigInteger, default=0)
    usable       = Column(Boolean, nullable=False, server_default="false")
    owner_id  = Column(BigInteger, ForeignKey("players.id", name="fk_items_owner", ondelete="SET NULL"), nullable=True)
    owner     = relationship("Player", foreign_keys=[owner_id])


class PlanetItem(Base):
    __tablename__ = "planet_items"
    planet_id = Column(BigInteger, ForeignKey("planets.id", name="fk_planet_items_planet", ondelete="CASCADE"), primary_key=True)
    item_id   = Column(BigInteger, ForeignKey("items.id", name="fk_planet_items_item", ondelete="CASCADE"), primary_key=True)
    quantity  = Column(BigInteger, default=0)


class ShipItem(Base):
    __tablename__ = "ship_items"
    ship_id  = Column(BigInteger, ForeignKey("ships.id", name="fk_ship_items_ship", ondelete="CASCADE"), primary_key=True)
    item_id  = Column(BigInteger, ForeignKey("items.id", name="fk_ship_items_item", ondelete="CASCADE"), primary_key=True)
    quantity = Column(BigInteger, default=0)


class SpaceDepot(Base):
    __tablename__ = "space_depots"
    node_id  = Column(BigInteger, ForeignKey("space_nodes.id", name="fk_space_depots_node", ondelete="CASCADE"), primary_key=True)
    item_id  = Column(BigInteger, ForeignKey("items.id", name="fk_space_depots_item", ondelete="CASCADE"), primary_key=True)
    quantity = Column(BigInteger, default=0)


class Notification(Base):
    __tablename__ = "notifications"

    id         = Column(BigInteger, primary_key=True, autoincrement=True)
    player_id  = Column(BigInteger, ForeignKey("players.id", name="fk_notifications_player", ondelete="CASCADE"), nullable=False)
    text       = Column(Text, nullable=False)
    read       = Column(Boolean, default=False)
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


class FcmToken(Base):
    __tablename__ = "fcm_tokens"

    id         = Column(BigInteger, primary_key=True, autoincrement=True)
    player_id  = Column(BigInteger, ForeignKey("players.id", name="fk_fcm_tokens_player", ondelete="CASCADE"), nullable=False)
    token      = Column(String(512), nullable=False, unique=True)
    created_at = Column(BigInteger, nullable=False)
