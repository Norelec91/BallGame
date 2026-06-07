import random
from dataclasses import dataclass

from .constants import (
    COMBAT_DEFENSE_WEIGHT,
    COMBAT_SCALE,
)


@dataclass
class GarrisonCombatResult:
    success: bool
    rounds: int
    ship_damage_taken: int


@dataclass
class ShipDuelResult:
    winner: object
    loser: object
    fight_rounds: int
    dmg_to_target: int
    dmg_to_attacker: int



def scaled_damage(attack: int, defense: int = 0) -> int:
    if attack <= 0:
        return 1
    mitigation = attack / (attack + COMBAT_DEFENSE_WEIGHT * defense)
    raw = attack * COMBAT_SCALE * mitigation * random.uniform(0.5, 1.5)
    return max(1, round(raw))


_MAX_DUEL_ROUNDS = 500

_STANCE_MULTIPLIERS = {
    "aggressive": (1.3, 0.8),
    "defensive":  (0.8, 1.3),
    "evasive":    (0.85, 1.0),
    "neutral":    (1.0, 1.0),
}
_EVASIVE_DODGE_CHANCE = 0.25


def _apply_stance_stats(stance: str, attack: int, defense: int) -> tuple:
    atk_mul, def_mul = _STANCE_MULTIPLIERS.get(stance, (1.0, 1.0))
    return round(attack * atk_mul), round(defense * def_mul)


def _avg(total: int, rounds: int) -> int:
    return round(total / rounds) if rounds > 0 else 0


def resolve_ship_vs_garrison(
    ship,
    ship_atk: int, ship_def: int,
    garrison_hp: int,
    garrison_atk: int, garrison_def: int,
    ship_stance: str = "neutral",
) -> GarrisonCombatResult:
    s_atk, s_def = _apply_stance_stats(ship_stance, ship_atk, ship_def)
    s_hp = ship.hp
    g_hp = garrison_hp
    rounds = 0
    total_to_ship = 0
    while s_hp > 1 and g_hp > 1 and rounds < _MAX_DUEL_ROUNDS:
        rounds += 1
        att_dodges = ship_stance == "evasive" and random.random() < _EVASIVE_DODGE_CHANCE
        d_garrison = scaled_damage(s_atk, garrison_def)
        d_ship = 0 if att_dodges else scaled_damage(garrison_atk, s_def)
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
    )


def resolve_ship_duel(
    attacker, target,
    att_atk: int, att_def: int,
    def_atk: int, def_def: int,
    att_stance: str = "neutral",
    def_stance: str = "neutral",
) -> ShipDuelResult:
    att_atk, att_def = _apply_stance_stats(att_stance, att_atk, att_def)
    def_atk, def_def = _apply_stance_stats(def_stance, def_atk, def_def)

    att_hp = attacker.hp
    tgt_hp = target.hp
    rounds = 0
    total_to_target = 0
    total_to_attacker = 0
    while att_hp > 1 and tgt_hp > 1 and rounds < _MAX_DUEL_ROUNDS:
        rounds += 1
        att_dodges = att_stance == "evasive" and random.random() < _EVASIVE_DODGE_CHANCE
        def_dodges = def_stance == "evasive" and random.random() < _EVASIVE_DODGE_CHANCE
        d_target   = 0 if def_dodges else scaled_damage(att_atk, def_def)
        d_attacker = 0 if att_dodges else scaled_damage(def_atk, att_def)
        total_to_target   += d_target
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
    )


