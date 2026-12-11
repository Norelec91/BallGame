"""Hostile NPC players: a small, config-driven registry.

An NPC player is a hostile computer-run player (a Player row with a fixed negative id, declared by
the config below) with a single maxed ship that hunts like a very aggressive player: it attacks
enemy ships, conquers worlds and claims free ones (api/services/npc_offensive_service.py). Its worlds
are defended only by their garrison. Every NPC
shares the same logic; they differ only in cosmetics and a few tuning knobs, captured by the
NPCPlayer dataclass below — so adding a new NPC is (almost) just another entry in NPC_PLAYERS.

Kio (id -3) is the only NPC. The Doronzo Empire (-1) and TheConquister (-2) were retired; their
negative ids stay unused.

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
    DEFAULT_NPC_MAX_CLAIMED_PLANETS,
)

# The eight ship module slots and the title used in an NPC defender's catalog module name; the
# rendered name is "<name_prefix> <label>" (e.g. "MFNB Weapon", "MFNB Terraformer"). The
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
    respawn_seconds: int                   # how long its wrecked ship waits before repairing itself
    # Defender ship name template, formatted with {prefix} (name_prefix), {suffix} (defender_suffix)
    # and {node} (node id). The default reproduces the historical "<prefix> <suffix> #<node>" format;
    # override it for an NPC that names its ships differently (e.g. "{prefix}{node}" -> "Raider42").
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
    # ascension_relationship_factor scales the player's ascension into the standing — +1 a bonus
    # (Kio), -1 a malus, 0 ignores ascension.
    base_relationship: int = 0
    ascension_relationship_factor: int = 0
    # Planets the NPC is granted when it owns none — on a fresh galaxy, at startup
    # (ensure_npc_player). It never re-fires later: an NPC down to one world makes it a capital, so it
    # can never reach zero. 0 = never auto-seeded (use tools/seed_npc_player.py instead).
    initial_planets: int = 0
    # Unclaimed worlds are claimed only while the NPC owns fewer planets than this.
    max_claimed_planets: int = DEFAULT_NPC_MAX_CLAIMED_PLANETS
    # Tag of the player faction the NPC leads (kept its member and leader on every tick while the
    # faction exists; the human leader it replaces becomes the deputy). Allies never fight, so it
    # neither attacks its members nor is attacked by them. None = no faction.
    faction_tag: str | None = None
    # Local hours [start, end) (GAME_TIMEZONE) when the NPC is "at work": it attacks and conquers
    # nothing, goes home and repairs; leaving and coming back are announced. None = always on duty.
    work_hours: tuple[int, int] | None = None


# Kio hunts everyone outside its faction, the Regno (tag REGNP): its single ship attacks any other
# player's ship and world it may (novice-protected players, sanctuaries and capitals excepted),
# whatever the relationship standing.
KIO = NPCPlayer(
    key="kio",
    username="Kio",
    npc_id=-3,
    announce_name="Kio",
    planet_prefix="Kio",
    name_prefix="MFNB",
    defender_suffix="",
    defender_name_template="{prefix} #{node}",  # defender ships are "MFNB #<node_id>" (no empty suffix)
    defender_level=DEFAULT_NPC_DEFENDER_LEVEL,
    defender_combat_bonus=DEFAULT_NPC_DEFENDER_COMBAT_BONUS,
    respawn_seconds=DEFAULT_NPC_DEFENDER_RESPAWN_SECONDS,
    defender_module_bonuses={"sensors": 7},
    can_attack_npcs=True,
    can_attack_players=True,
    can_claim=True,
    base_relationship=50,             # players start on good terms with Kio
    ascension_relationship_factor=1,  # ascension is a bonus, summed toward the +100 cap
    initial_planets=1,                # a single (capital) world on a fresh galaxy; grows by its raids
    faction_tag="REGNP",              # the Regno: Kio leads it (allies never fight each other)
    work_hours=(0, 6),                # at work from midnight to 6 (Italian time): no attacks
)

# The registry. Add a new hostile NPC by appending its NPCPlayer here (then give it planets via
# tools/seed_npc_player.py); the defender/respawn/offensive machinery picks it up automatically.
NPC_PLAYERS: tuple[NPCPlayer, ...] = (KIO,)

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


def planet_name(npc_player: NPCPlayer, number: int) -> str:
    """The NPC's name for the world it holds as its `number`-th: "<number> - <prefix>" (e.g. "3 - Kio").
    Every world the NPC takes is renamed so; the caller picks the lowest number no node uses yet
    (galaxy_generation.next_npc_planet_name). Matched by is_reserved_planet_name."""
    return f"{number} - {npc_player.planet_prefix}"


def planet_number(npc_player: NPCPlayer, name: str | None) -> int | None:
    """The number in one of this NPC's planet names ("3 - Kio" -> 3), or None for any other name."""
    m = re.match(r"^(\d+) - " + re.escape(npc_player.planet_prefix) + r"$", (name or "").strip(), re.IGNORECASE)
    return int(m.group(1)) if m else None


def defender_module_names(npc_player: NPCPlayer) -> dict:
    """Slot -> shared catalog module name for this NPC's defenders (e.g.
    {"weapon": "MFNB Weapon", ...})."""
    return {slot: f"{npc_player.name_prefix} {label}" for slot, label in _MODULE_SLOT_LABELS.items()}


def defender_module_bonus(npc_player: NPCPlayer, slot: str) -> int:
    """Bonus to forge a defender's module for this slot: the per-slot override if set, else the
    NPC's combat bonus."""
    return npc_player.defender_module_bonuses.get(slot, npc_player.defender_combat_bonus)


# Reserved planet names: "<n> - <prefix>" (planet_name) and the former "<prefix>-<n>" for any NPC.
# The NPC owns this namespace, so players cannot claim, rename, or register a planet to one of them.
_PREFIXES = "|".join(re.escape(n.planet_prefix) for n in NPC_PLAYERS)
_RESERVED_PLANET_RE = re.compile(
    r"^((" + _PREFIXES + r")-\d+|\d+\s*-\s*(" + _PREFIXES + r"))$",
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
    """True for names in any NPC's reserved planet namespace ("<n> - <prefix>", or "<prefix>-<n>")."""
    return bool(_RESERVED_PLANET_RE.match((name or "").strip()))


def is_reserved_ship_name(name: str) -> bool:
    """True for names in any NPC's reserved defender namespace."""
    return bool(_RESERVED_SHIP_RE.match((name or "").strip()))


def is_at_work(npc_player: NPCPlayer, local_hour: int) -> bool:
    """Whether the NPC is at work (off the hunt) at this local hour of the day."""
    if not npc_player.work_hours:
        return False
    start, end = npc_player.work_hours
    if start <= end:
        return start <= local_hour < end
    return local_hour >= start or local_hour < end   # a shift across midnight, e.g. (22, 6)
