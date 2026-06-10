"""Hostile NPC factions: a small, config-driven registry.

A faction is a hostile NPC "empire" (a Player row with a fixed negative id, declared by the config
below) that owns planets, garrisons each with a maxed defender ship, and runs a periodic offensive
against players. Every faction shares the same logic; they differ only in cosmetics and a few tuning
knobs, captured by the Faction dataclass below — so adding a new NPC is (almost) just another entry
in FACTIONS.

The Doronzo Empire is the first faction (id -1). Its rendered names (defender ships, catalog
modules, reserved planet names) are reproduced exactly by the helpers here, so its existing rows are
reused.

Identity convention: NPCs live in the negative id space, so "is this owner a faction NPC?" is
`owner_id < 0`; the specific faction is resolved from the player's username via faction_for_username.
Each faction declares its own negative npc_id (unique across factions), so minting an NPC needs no
id allocation/scan. This module stays DB-free: it owns the config and pure name helpers only.
"""
import re
from dataclasses import dataclass, field

from .constants import (
    DORONZO_DEFENDER_COMBAT_BONUS,
    DORONZO_DEFENDER_LEVEL,
    DORONZO_DEFENDER_RESPAWN_SECONDS,
    DORONZO_OFFENSIVE_INTERVAL_SECONDS,
    DORONZO_OFFENSIVE_PLANET_COUNT,
)

# The eight ship module slots and the title used in a faction defender's catalog module name; the
# rendered name is "<name_prefix> <label>" (e.g. "Doronzo Weapon", "Doronzo Terraformer"). The
# cloaking slot is intentionally absent — a faction defender carries no cloak (always detectable).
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
class Faction:
    """Configuration for one hostile NPC faction. Behavior is shared across factions; only these
    fields vary. `key` is a stable identifier (used as the primary key of FactionState)."""
    key: str
    username: str                          # the NPC Player.username (its identity)
    npc_id: int                            # fixed negative Player.id for the NPC (unique per faction)
    announce_name: str                     # public name used in (Italian) Telegram announcements
    planet_prefix: str                     # reserved planet names "<planet_prefix>-<node_id>"
    name_prefix: str                       # defender ship / catalog module name prefix
    defender_suffix: str                   # defender ship name "<name_prefix> <defender_suffix> #<node>"
    defender_level: int                    # hull/HP tier (one above the player cap)
    defender_combat_bonus: int             # combat-slot module bonus (one above the player cap)
    respawn_seconds: int                   # cooldown before a destroyed defender re-seeds
    offensive_interval_seconds: int        # how often the offensive runs
    offensive_count: int                   # idle defenders sent per offensive wave
    # Per-slot module bonus overrides for the weak (non-combat) slots; slots absent here are forged
    # at defender_combat_bonus.
    defender_module_bonuses: dict = field(default_factory=dict)


DORONZO = Faction(
    key="doronzo",
    username="Doronzo Empire",
    npc_id=-1,
    announce_name="Impero Doronzo",
    planet_prefix="DORONZO",
    name_prefix="Doronzo",
    defender_suffix="Sentinel",
    defender_level=DORONZO_DEFENDER_LEVEL,
    defender_combat_bonus=DORONZO_DEFENDER_COMBAT_BONUS,
    respawn_seconds=DORONZO_DEFENDER_RESPAWN_SECONDS,
    offensive_interval_seconds=DORONZO_OFFENSIVE_INTERVAL_SECONDS,
    offensive_count=DORONZO_OFFENSIVE_PLANET_COUNT,
    defender_module_bonuses={"sensors": 7},
)

# The registry. Add a new hostile NPC by appending its Faction here (then give it planets via
# tools/seed_faction.py); the defender/respawn/offensive machinery picks it up automatically.
FACTIONS: tuple[Faction, ...] = (DORONZO,)

_BY_USERNAME = {f.username: f for f in FACTIONS}

# Fail fast on a misconfigured registry: usernames and npc_ids must be unique, and every npc_id must
# be negative (the NPC id space, kept clear of real players' positive ids).
if len(_BY_USERNAME) != len(FACTIONS):
    raise ValueError("FACTIONS have duplicate usernames")
if len({f.npc_id for f in FACTIONS}) != len(FACTIONS):
    raise ValueError("FACTIONS have duplicate npc_ids")
if any(f.npc_id >= 0 for f in FACTIONS):
    raise ValueError("a faction npc_id must be negative")


def faction_for_username(username: str | None) -> Faction | None:
    """The faction whose NPC carries this username, or None for a human player / unknown name."""
    if not username:
        return None
    return _BY_USERNAME.get(username)


def faction_by_key(key: str) -> Faction | None:
    """The faction with this key, or None."""
    return next((f for f in FACTIONS if f.key == key), None)


def defender_name(faction: Faction, node_id: int) -> str:
    """Reserved name of the defender ship guarding this faction's planet at the given node id.
    Derived from the node id (not the planet name) so it is always unique and within the ships.name
    32-char limit, even after the faction conquers a long-named player world."""
    return f"{faction.name_prefix} {faction.defender_suffix} #{node_id}"


def planet_name(faction: Faction, node_id: int) -> str:
    """Reserved core-planet name for this faction at the given node id ("<prefix>-<node_id>"). A pure
    function of the node id (like defender_name), so a seeded core planet needs no running counter
    and the name is always unique and stable. Matched by is_reserved_planet_name."""
    return f"{faction.planet_prefix}-{node_id}"


def defender_module_names(faction: Faction) -> dict:
    """Slot -> shared catalog module name for this faction's defenders (e.g.
    {"weapon": "Doronzo Weapon", ...})."""
    return {slot: f"{faction.name_prefix} {label}" for slot, label in _MODULE_SLOT_LABELS.items()}


def defender_module_bonus(faction: Faction, slot: str) -> int:
    """Bonus to forge a defender's module for this slot: the per-slot override if set, else the
    faction's combat bonus."""
    return faction.defender_module_bonuses.get(slot, faction.defender_combat_bonus)


# Reserved planet names: "<prefix>-<n>" for any faction. The seeder owns this namespace, so players
# cannot claim, rename, or register a planet to one of them.
_RESERVED_PLANET_RE = re.compile(
    r"^(" + "|".join(re.escape(f.planet_prefix) for f in FACTIONS) + r")-\d+$",
    re.IGNORECASE,
)
# Reserved defender ship names: "<name_prefix> <defender_suffix> #<n>" for any faction, plus the
# legacy Doronzo form "DORONZO-<n> Sentinel" so pre-existing defenders stay reserved.
_RESERVED_SHIP_RE = re.compile(
    r"^("
    + "|".join(
        rf"{re.escape(f.name_prefix)} {re.escape(f.defender_suffix)} #\d+" for f in FACTIONS
    )
    + r"|DORONZO-\d+ Sentinel)$",
    re.IGNORECASE,
)


def is_reserved_planet_name(name: str) -> bool:
    """True for names matching any faction's reserved planet core pattern (<prefix>-<n>)."""
    return bool(_RESERVED_PLANET_RE.match((name or "").strip()))


def is_reserved_ship_name(name: str) -> bool:
    """True for names in any faction's reserved defender namespace (or the legacy Doronzo form)."""
    return bool(_RESERVED_SHIP_RE.match((name or "").strip()))
