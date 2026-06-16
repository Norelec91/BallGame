'use strict';

/* Combat-preview math — a pure, DOM-free leaf (like projection.js). It mirrors the backend's combat
 * model (game/combat.py + game/economy.py effective stats) so the client preview matches the numbers
 * combat resolves with. Inputs are plain stat objects/primitives; nothing here reads S or the DOM.
 * app-core's open*PreviewModal builders compute the render config and call into these.
 */

// Garrison HP scales with planet level (1000 * level) plus a base home-turf bonus
// of one level's worth; attack/defense get +GARRISON_ATK_DEF_BONUS. A level L planet
// defends with HP 1000 * (L + 1) and attack/defense L + 1.
const GARRISON_BASE_HP          = 1000;
const GARRISON_HP_PER_LEVEL     = 1000;
const GARRISON_HP_PER_STABILITY = 0;
const GARRISON_ATK_DEF_BONUS    = 1;

// Mirror of game/combat.py scaled_damage and constants, kept in sync with the backend.
const COMBAT_SCALE = 100;
const COMBAT_DEFENSE_WEIGHT = 2;
const COMBAT_DAMAGE_SPREAD = 0.5; // matches random.uniform(0.5, 1.5)

function shipCombatPreviewStats(ship) {
  if (!ship) return { powered: false, attack: 0, defense: 0, hp: 0, hull: 0 };
  // Server-computed (game/economy.py) effective stats, so the preview matches the
  // numbers combat resolves with, including forge output modifiers and power gating.
  return {
    powered: !!ship.powered,
    attack: ship.effective_attack ?? 0,
    defense: ship.effective_defense ?? 0,
    hp: Number(ship.hp || 0),
    hull: Number(ship.hull || 0),
  };
}

function planetGarrisonStats(planet) {
  const level    = Math.max(0, Number(planet?.level    || 0));
  const stability = Math.max(0, Number(planet?.stability || 0));
  const hp = GARRISON_BASE_HP + level * GARRISON_HP_PER_LEVEL + stability * GARRISON_HP_PER_STABILITY;
  const atkDef = level + GARRISON_ATK_DEF_BONUS;
  return { powered: true, attack: atkDef, defense: atkDef, hp, hull: hp, level, stability };
}

function clampCombatChance(value) {
  return Math.max(5, Math.min(95, Math.round(value)));
}

function stanceCombatPreviewModifiers(stance) {
  if (stance === 'aggressive') return { damage: 1.3, defense: 0.8, dodge: 0 };
  if (stance === 'defensive') return { damage: 0.8, defense: 1.3, dodge: 0 };
  if (stance === 'evasive') return { damage: 0.85, defense: 1, dodge: 0.25 };
  return { damage: 1, defense: 1, dodge: 0 };
}

// Seeded PRNG (xmur3 hash -> mulberry32) so the win-chance preview is a pure
// function of the matchup: the same fight always shows the same percentage, and
// the number only moves when the underlying stats actually change. Re-rolling
// Math.random() on every render made an unchanged fight flicker by several points
// per open, which read as the preview being "random".
function xmur3(str) {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return h >>> 0;
  };
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function combatScaledDamage(attack, defense, rng) {
  if (attack <= 0) return 1;
  const mitigation = attack / (attack + COMBAT_DEFENSE_WEIGHT * defense);
  const roll = 1 - COMBAT_DAMAGE_SPREAD + rng() * 2 * COMBAT_DAMAGE_SPREAD;
  return Math.max(1, Math.round(attack * COMBAT_SCALE * mitigation * roll));
}

// Monte Carlo estimate of the win chance, replaying the real combat loop. When
// defenderTiesWin is true (planet garrison), a round that destroys both sides
// counts as a defender win (home turf advantage).
function attackSuccessPreview(attacker, target, stance, { defenderTiesWin = false } = {}) {
  const mods = stanceCombatPreviewModifiers(stance);
  const attackerHp = Math.max(0, Number(attacker.hp || 0));
  const targetHp = Math.max(0, Number(target.hp || 0));
  const sAtk = Math.max(0, Math.round(Number(attacker.attack || 0) * mods.damage));
  const sDef = Math.max(0, Math.round(Number(attacker.defense || 0) * mods.defense));
  const tAtk = Math.max(0, Number(target.attack || 0));
  const tDef = Math.max(0, Number(target.defense || 0));

  if (!attackerHp || !targetHp) {
    return { label: 'UNKNOWN', tone: 'unknown', detail: 'Missing hull data' };
  }

  // Seed the Monte Carlo from the matchup itself so reopening the same fight shows
  // the same estimate; 2000 trials keep the sampling error to ~1 point.
  const seedKey = `${attackerHp}|${sAtk}|${sDef}|${targetHp}|${tAtk}|${tDef}|${mods.dodge}|${defenderTiesWin ? 1 : 0}`;
  const rng = mulberry32(xmur3(seedKey)());

  const TRIALS = 2000;
  let wins = 0;
  let totalRounds = 0;
  for (let i = 0; i < TRIALS; i++) {
    let sh = attackerHp;
    let gh = targetHp;
    let rounds = 0;
    while (sh > 1 && gh > 1 && rounds < 500) {
      rounds++;
      const dodges = rng() < mods.dodge;
      gh -= combatScaledDamage(sAtk, tDef, rng);
      sh -= dodges ? 0 : combatScaledDamage(tAtk, sDef, rng);
    }
    if (gh <= 1 && (!defenderTiesWin || sh > 1)) wins++;
    totalRounds += rounds;
  }

  const pct = clampCombatChance((100 * wins) / TRIALS);
  const avgRounds = Math.max(1, Math.round(totalRounds / TRIALS));
  const tone = pct >= 70 ? 'good' : pct >= 45 ? 'even' : 'bad';
  return {
    label: `~${pct}%`,
    tone,
    detail: `Est. ${avgRounds} round${avgRounds === 1 ? '' : 's'}`,
  };
}

export {
  GARRISON_BASE_HP, GARRISON_HP_PER_LEVEL, GARRISON_HP_PER_STABILITY, GARRISON_ATK_DEF_BONUS,
  COMBAT_SCALE, COMBAT_DEFENSE_WEIGHT, COMBAT_DAMAGE_SPREAD,
  shipCombatPreviewStats, planetGarrisonStats, clampCombatChance, stanceCombatPreviewModifiers,
  xmur3, mulberry32, combatScaledDamage, attackSuccessPreview,
};
