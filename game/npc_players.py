"""Hostile NPC players: a small, config-driven registry.

An NPC player is a hostile "empire" (a Player row with a fixed negative id, declared by the config
below) that owns planets, garrisons each with a maxed defender ship, and runs a periodic offensive.
They are ordinary players in every visible respect — they just happen to be computer-run. Every NPC
shares the same logic; they differ only in cosmetics and a few tuning knobs, captured by the
NPCPlayer dataclass below — so adding a new NPC is (almost) just another entry in NPC_PLAYERS.

The Doronzo Empire is the first NPC (id -1). Its rendered names (defender ships, catalog modules,
reserved planet names) are reproduced exactly by the helpers here, so its existing rows are reused.

Identity convention: NPCs live in the negative id space, so "is this owner an NPC?" is
`owner_id < 0`; the specific NPC is resolved from the player's username via npc_player_for_username.
Each NPC declares its own negative npc_id (unique across NPCs), so minting an NPC needs no id
allocation/scan. This module stays DB-free: it owns the config and pure name helpers only.
"""
import re
from dataclasses import dataclass, field

from .constants import (
    DEFAULT_NPC_DEFENDER_COMBAT_BONUS,
    DEFAULT_NPC_DEFENDER_LEVEL,
    DEFAULT_NPC_DEFENDER_RESPAWN_SECONDS,
    DEFAULT_NPC_OFFENSIVE_INTERVAL_SECONDS,
)

# The eight ship module slots and the title used in an NPC defender's catalog module name; the
# rendered name is "<name_prefix> <label>" (e.g. "Doronzo Weapon", "Doronzo Terraformer"). The
# cloaking slot is intentionally absent — an NPC defender carries no cloak (always detectable).
_MODULE_SLOT_LABELS = {
    "weapon":    "Weapon",
    "shields":   "Shields",
    "engine":    "Engine",
    "sensors":   "Sensors",
    "terraform": "Terraformer",
    "generator": "Generator",
    "battery":   "Battery",
}


@dataclass(frozen=True)
class NPCPlayer:
    """Configuration for one hostile NPC player. Behavior is shared across NPCs; only these fields
    vary. `key` is a stable identifier (used as the primary key of NPCPlayerState)."""
    key: str
    username: str                          # the NPC Player.username (its identity)
    npc_id: int                            # fixed negative Player.id for the NPC (unique per NPC)
    announce_name: str                     # public name used in (Italian) Telegram announcements
    planet_prefix: str                     # reserved planet names "<planet_prefix>-<node_id>"
    name_prefix: str                       # defender ship / catalog module name prefix
    defender_suffix: str                   # defender ship name "<name_prefix> <defender_suffix> #<node>"
    defender_level: int                    # hull/HP tier (one above the player cap)
    defender_combat_bonus: int             # combat-slot module bonus (one above the player cap)
    respawn_seconds: int                   # cooldown before a destroyed defender re-seeds
    offensive_interval_seconds: int        # how often the offensive runs
    # Defender ship name template, formatted with {prefix} (name_prefix), {suffix} (defender_suffix)
    # and {node} (node id). The default reproduces the historical "<prefix> <suffix> #<node>" format;
    # override it for an NPC that names its ships differently (e.g. TheConquister -> "TheConquister42").
    defender_name_template: str = "{prefix} {suffix} #{node}"
    # Per-slot module bonus overrides for the weak (non-combat) slots; slots absent here are forged
    # at defender_combat_bonus.
    defender_module_bonuses: dict = field(default_factory=dict)
    # Whether the offensive may target other NPCs' worlds. When False this NPC does not raid rival
    # NPCs; when True its raids may also conquer them.
    can_attack_npcs: bool = False
    # Whether the offensive may target real players' worlds. When False this NPC never touches human
    # players; defaults True.
    can_attack_players: bool = True
    # Whether the offensive may claim unclaimed neutral worlds. When False this NPC never colonizes
    # empty worlds; it only fights the owned worlds its can_attack_* flags allow. Defaults True.
    can_claim: bool = True
    # Per-player relationship (game/relationships.py): a new player starts at base_relationship with
    # this NPC, and the NPC raids them only while their effective standing is <= 0.
    # ascension_relationship_factor scales the player's ascension into the standing — Kio +1 (a
    # bonus), TheConquister -1 (a malus), Doronzo 0 (ignores ascension).
    base_relationship: int = 0
    ascension_relationship_factor: int = 0


DORONZO = NPCPlayer(
    key="doronzo",
    username="Doronzo Empire",
    npc_id=-1,
    announce_name="Impero Doronzo",
    planet_prefix="DORONZO",
    name_prefix="Doronzo",
    defender_suffix="Sentinel",
    defender_level=DEFAULT_NPC_DEFENDER_LEVEL,
    defender_combat_bonus=DEFAULT_NPC_DEFENDER_COMBAT_BONUS,
    respawn_seconds=DEFAULT_NPC_DEFENDER_RESPAWN_SECONDS,
    offensive_interval_seconds=DEFAULT_NPC_OFFENSIVE_INTERVAL_SECONDS,
    defender_module_bonuses={"sensors": 7},
    can_attack_npcs=True,
    can_attack_players=True,
    can_claim=True,
    base_relationship=-50,  # players start hostile to Doronzo; it ignores ascension (factor 0)
)

THECONQUISTER = NPCPlayer(
    key="theconquister",
    username="TheConquister",
    npc_id=-2,
    announce_name="IL CONQUISTATORE",
    planet_prefix="TheConquister",
    name_prefix="TheConquister",
    defender_suffix="",
    defender_name_template="{prefix}{node}",  # defender ships are "TheConquister<node_id>"
    defender_level=DEFAULT_NPC_DEFENDER_LEVEL,
    defender_combat_bonus=DEFAULT_NPC_DEFENDER_COMBAT_BONUS,
    respawn_seconds=DEFAULT_NPC_DEFENDER_RESPAWN_SECONDS,
    offensive_interval_seconds=DEFAULT_NPC_OFFENSIVE_INTERVAL_SECONDS,
    defender_module_bonuses={"sensors": 7},
    can_attack_npcs=False,
    can_attack_players=True,
    can_claim=False,
    base_relationship=-50,             # players start hostile to TheConquister (mirror of Kio's +50)
    ascension_relationship_factor=-1,  # ascension is a malus: it deepens the hostility toward -100
)

# Kio is peaceful toward players by default: it starts at a positive standing (+50) and counts each
# player's ascension as a relationship bonus, so it raids a player only once provoked into hostility
# (standing <= 0). It also raids other NPCs and claims neutral worlds.
KIO = NPCPlayer(
    key="kio",
    username="Kio",
    npc_id=-3,
    announce_name="Kio",
    planet_prefix="Kio",
    name_prefix="MFNB",
    defender_suffix="",
    defender_level=DEFAULT_NPC_DEFENDER_LEVEL,
    defender_combat_bonus=DEFAULT_NPC_DEFENDER_COMBAT_BONUS,
    respawn_seconds=DEFAULT_NPC_DEFENDER_RESPAWN_SECONDS,
    offensive_interval_seconds=DEFAULT_NPC_OFFENSIVE_INTERVAL_SECONDS,  # 1 offensive/hour
    defender_module_bonuses={"sensors": 7},
    can_attack_npcs=True,
    can_attack_players=True,
    can_claim=True,
    base_relationship=50,             # players start on good terms with Kio
    ascension_relationship_factor=1,  # ascension is a bonus, summed toward the +100 cap
)

# The registry. Add a new hostile NPC by appending its NPCPlayer here (then give it planets via
# tools/seed_npc_player.py); the defender/respawn/offensive machinery picks it up automatically.
NPC_PLAYERS: tuple[NPCPlayer, ...] = (DORONZO, THECONQUISTER, KIO)

_BY_USERNAME = {n.username: n for n in NPC_PLAYERS}

# Fail fast on a misconfigured registry: usernames and npc_ids must be unique, and every npc_id must
# be negative (the NPC id space, kept clear of real players' positive ids).
if len(_BY_USERNAME) != len(NPC_PLAYERS):
    raise ValueError("NPC_PLAYERS have duplicate usernames")
if len({n.npc_id for n in NPC_PLAYERS}) != len(NPC_PLAYERS):
    raise ValueError("NPC_PLAYERS have duplicate npc_ids")
if any(n.npc_id >= 0 for n in NPC_PLAYERS):
    raise ValueError("an NPC npc_id must be negative")


def npc_player_for_username(username: str | None) -> NPCPlayer | None:
    """The NPC whose Player carries this username, or None for a human player / unknown name."""
    if not username:
        return None
    return _BY_USERNAME.get(username)


def npc_player_by_key(key: str) -> NPCPlayer | None:
    """The NPC with this key, or None."""
    return next((n for n in NPC_PLAYERS if n.key == key), None)


def defender_name(npc_player: NPCPlayer, node_id: int) -> str:
    """Reserved name of the defender ship guarding this NPC's planet at the given node id. Derived
    from the node id (not the planet name) so it is always unique and within the ships.name 32-char
    limit, even after the NPC conquers a long-named player world."""
    return npc_player.defender_name_template.format(
        prefix=npc_player.name_prefix, suffix=npc_player.defender_suffix, node=node_id
    )


def planet_name(npc_player: NPCPlayer, node_id: int) -> str:
    """Reserved core-planet name for this NPC at the given node id ("<prefix>-<node_id>"). A pure
    function of the node id (like defender_name), so a seeded core planet needs no running counter
    and the name is always unique and stable. Matched by is_reserved_planet_name."""
    return f"{npc_player.planet_prefix}-{node_id}"


def defender_module_names(npc_player: NPCPlayer) -> dict:
    """Slot -> shared catalog module name for this NPC's defenders (e.g.
    {"weapon": "Doronzo Weapon", ...})."""
    return {slot: f"{npc_player.name_prefix} {label}" for slot, label in _MODULE_SLOT_LABELS.items()}


def defender_module_bonus(npc_player: NPCPlayer, slot: str) -> int:
    """Bonus to forge a defender's module for this slot: the per-slot override if set, else the
    NPC's combat bonus."""
    return npc_player.defender_module_bonuses.get(slot, npc_player.defender_combat_bonus)


# Reserved planet names: "<prefix>-<n>" for any NPC. The seeder owns this namespace, so players
# cannot claim, rename, or register a planet to one of them.
_RESERVED_PLANET_RE = re.compile(
    r"^(" + "|".join(re.escape(n.planet_prefix) for n in NPC_PLAYERS) + r")-\d+$",
    re.IGNORECASE,
)
# Reserved defender ship names: each NPC's defender_name namespace (its name template with the node
# id as any run of digits). Derived from the same template defender_name uses, so the two stay in
# sync: render with a sentinel node, escape the literal parts, then swap the sentinel for \d+.
_NODE_SENTINEL = "\x00"
_RESERVED_SHIP_RE = re.compile(
    r"^("
    + "|".join(
        re.escape(
            n.defender_name_template.format(
                prefix=n.name_prefix, suffix=n.defender_suffix, node=_NODE_SENTINEL
            )
        ).replace(re.escape(_NODE_SENTINEL), r"\d+")
        for n in NPC_PLAYERS
    )
    + r")$",
    re.IGNORECASE,
)


def is_reserved_planet_name(name: str) -> bool:
    """True for names matching any NPC's reserved planet core pattern (<prefix>-<n>)."""
    return bool(_RESERVED_PLANET_RE.match((name or "").strip()))


def is_reserved_ship_name(name: str) -> bool:
    """True for names in any NPC's reserved defender namespace."""
    return bool(_RESERVED_SHIP_RE.match((name or "").strip()))
