import random
from dataclasses import dataclass, replace

from .constants import (
    COMBAT_ACCURACY_CAP,
    COMBAT_ACCURACY_HALF,
    COMBAT_AMBUSH_MULTIPLIER,
    COMBAT_CRIT_CHANCE_CAP,
    COMBAT_CRIT_HALF,
    COMBAT_CRIT_MULTIPLIER,
    COMBAT_DEFENSE_WEIGHT,
    COMBAT_SCALE,
)
from .economy import detection_tier


@dataclass
class ShipCombatStats:
    """Combat-relevant stats for one side of a fight. atk/defense drive damage; sensors,
    speed, and cloak drive initiative, accuracy/crit, and ambush. A garrison is modeled as a
    side with speed = cloak = 0 and sensors set to its home 'watch' rating."""
    atk: int
    defense: int
    sensors: int = 0
    speed: int = 0
    cloak: int = 0
    stance: str = "neutral"


@dataclass
class GarrisonCombatResult:
    success: bool
    rounds: int
    ship_damage_taken: int
    ambush: bool = False
    opening_side: str = "defender"


@dataclass
class ShipDuelResult:
    winner: object
    loser: object
    fight_rounds: int
    dmg_to_target: int
    dmg_to_attacker: int
    ambush: bool = False
    opening_side: str = "attacker"
    opening_damage: int = 0
    attacker_crits: int = 0


_MAX_DUEL_ROUNDS = 500

_STANCE_MULTIPLIERS = {
    "aggressive": (1.3, 0.8),
    "defensive":  (0.8, 1.3),
    "evasive":    (0.85, 1.0),
    "neutral":    (1.0, 1.0),
}
_EVASIVE_DODGE_CHANCE = 0.25


def _saturating(edge: int, cap: float, half: int) -> float:
    """Map a positive sensors-minus-speed edge onto [0, cap) via cap * edge / (edge + half).
    Same shape as scaled_damage's mitigation, so it is independent of the absolute
    module-bonus scale. A non-positive edge (no sensor advantage) yields 0."""
    if edge <= 0:
        return 0.0
    return cap * edge / (edge + half)


def scaled_damage(attack: int, defense: int = 0, accuracy: float = 0.0) -> int:
    if attack <= 0:
        return 1
    mitigation = attack / (attack + COMBAT_DEFENSE_WEIGHT * defense)
    # Accuracy lifts the roll's lower bound toward 1.5, shrinking the downside spread; the
    # default 0.0 reproduces the original uniform(0.5, 1.5) roll.
    low = min(0.5 + accuracy, 1.5)
    raw = attack * COMBAT_SCALE * mitigation * random.uniform(low, 1.5)
    return max(1, round(raw))


def _apply_stance(stats: ShipCombatStats) -> ShipCombatStats:
    """Return a copy with atk/defense scaled by the stance; sensors/speed/cloak unchanged."""
    atk_mul, def_mul = _STANCE_MULTIPLIERS.get(stats.stance, (1.0, 1.0))
    return replace(stats, atk=round(stats.atk * atk_mul), defense=round(stats.defense * def_mul))


def _strike(attacker: ShipCombatStats, defender: ShipCombatStats) -> tuple:
    """One hit from attacker to defender. The attacker's sensors versus the defender's speed
    (evasion) raise accuracy (the damage-roll floor) and grant a crit chance. Returns
    (damage, is_crit)."""
    edge = attacker.sensors - defender.speed
    accuracy = _saturating(edge, COMBAT_ACCURACY_CAP, COMBAT_ACCURACY_HALF)
    dmg = scaled_damage(attacker.atk, defender.defense, accuracy=accuracy)
    is_crit = random.random() < _saturating(edge, COMBAT_CRIT_CHANCE_CAP, COMBAT_CRIT_HALF)
    if is_crit:
        dmg = max(1, round(dmg * COMBAT_CRIT_MULTIPLIER))
    return dmg, is_crit


def _is_ambush(defender_sensors: int, attacker_cloak: int) -> bool:
    """True when a cloaked attacker gets the drop: the attacker must actually run cloaking
    (cloak > 0) and the defender must fail to resolve it to 'intel' (the cloak beats the
    defender's sensors / watch: a tie goes to the defender). A blind but uncloaked attacker does
    not ambush."""
    return attacker_cloak > 0 and detection_tier(defender_sensors, attacker_cloak) != "intel"


def _avg(total: int, rounds: int) -> int:
    return round(total / rounds) if rounds > 0 else 0


def resolve_ship_vs_garrison(
    ship,
    ship_stats: ShipCombatStats,
    garrison_stats: ShipCombatStats,
    garrison_hp: int,
) -> GarrisonCombatResult:
    s = _apply_stance(ship_stats)
    g = _apply_stance(garrison_stats)
    s_hp = ship.hp
    g_hp = garrison_hp

    # Home turf: the garrison fires the opening salvo, unless a cloaked ship slips past its
    # watch and ambushes (an amplified, undodgeable decloak alpha strike).
    ambush = _is_ambush(garrison_stats.sensors, ship_stats.cloak)
    opening_side = "attacker" if ambush else "defender"
    total_to_ship = 0
    if ambush:
        dmg, _ = _strike(s, g)
        g_hp -= max(1, round(dmg * COMBAT_AMBUSH_MULTIPLIER))
    else:
        dmg, _ = _strike(g, s)
        s_hp -= dmg
        total_to_ship += dmg

    rounds = 0
    while s_hp > 1 and g_hp > 1 and rounds < _MAX_DUEL_ROUNDS:
        rounds += 1
        att_dodges = ship_stats.stance == "evasive" and random.random() < _EVASIVE_DODGE_CHANCE
        d_garrison, _ = _strike(s, g)
        d_ship = 0 if att_dodges else _strike(g, s)[0]
        g_hp -= d_garrison
        s_hp -= d_ship
        total_to_ship += d_ship
    # Home turf: ties go to the defender. A round that destroys both sides counts
    # as a failed assault, so the ship must still be alive to take the planet.
    success = g_hp <= 1 and s_hp > 1
    ship.hp = max(1, s_hp) if success else 1
    return GarrisonCombatResult(
        success=success,
        rounds=rounds,
        ship_damage_taken=total_to_ship,
        ambush=ambush,
        opening_side=opening_side,
    )


def resolve_ship_duel(
    attacker, target,
    att: ShipCombatStats,
    dfn: ShipCombatStats,
) -> ShipDuelResult:
    a = _apply_stance(att)
    d = _apply_stance(dfn)
    att_hp = attacker.hp
    tgt_hp = target.hp

    # Opening salvo. An attacker the defender cannot resolve to "intel" decloaks and strikes
    # first (ambush: amplified, bypasses evasive dodge). Otherwise the side with the higher
    # engine_speed + sensors opens fire; the attacker wins ties, having chosen to engage.
    ambush = _is_ambush(dfn.sensors, att.cloak)
    if ambush:
        opening_side = "attacker"
    else:
        att_initiative = att.speed + att.sensors
        def_initiative = dfn.speed + dfn.sensors
        opening_side = "attacker" if att_initiative >= def_initiative else "defender"

    attacker_crits = 0
    opening_damage = 0
    if opening_side == "attacker":
        dmg, crit = _strike(a, d)
        if ambush:
            dmg = max(1, round(dmg * COMBAT_AMBUSH_MULTIPLIER))
        elif dfn.stance == "evasive" and random.random() < _EVASIVE_DODGE_CHANCE:
            dmg = 0  # a telegraphed (non-ambush) opener can still be evaded
        tgt_hp -= dmg
        opening_damage = dmg
        if crit and dmg > 0:
            attacker_crits += 1
    else:
        dmg, _ = _strike(d, a)
        if att.stance == "evasive" and random.random() < _EVASIVE_DODGE_CHANCE:
            dmg = 0
        att_hp -= dmg
        opening_damage = dmg

    rounds = 0
    total_to_target = 0
    total_to_attacker = 0
    while att_hp > 1 and tgt_hp > 1 and rounds < _MAX_DUEL_ROUNDS:
        rounds += 1
        att_dodges = att.stance == "evasive" and random.random() < _EVASIVE_DODGE_CHANCE
        def_dodges = dfn.stance == "evasive" and random.random() < _EVASIVE_DODGE_CHANCE
        if def_dodges:
            d_target, t_crit = 0, False
        else:
            d_target, t_crit = _strike(a, d)
        d_attacker = 0 if att_dodges else _strike(d, a)[0]
        if t_crit and d_target > 0:
            attacker_crits += 1
        total_to_target += d_target
        total_to_attacker += d_attacker
        tgt_hp -= d_target
        att_hp -= d_attacker

    attacker_wins = att_hp > 1
    if attacker_wins:
        winner, loser = attacker, target
        winner.hp = max(1, att_hp)
    else:
        winner, loser = target, attacker
        winner.hp = max(1, tgt_hp)
    loser.hp = 1
    return ShipDuelResult(
        winner,
        loser,
        rounds,
        _avg(total_to_target, rounds),
        _avg(total_to_attacker, rounds),
        ambush=ambush,
        opening_side=opening_side,
        opening_damage=opening_damage,
        attacker_crits=attacker_crits,
    )
