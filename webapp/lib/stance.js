'use strict';

/* Combat-stance model: the three stances, their labels and bonus strings, and the cycle order. A pure
 * leaf module. The stance toggle button is ui/StanceButton.svelte (which imports this model); the old
 * stanceButtonHtml() string + app-core's wireStanceButton() DOM wiring were retired with it.
 */

const DEFAULT_STANCE = 'defensive';

const STANCE_LABELS = {
  aggressive: 'Aggressive',
  defensive:  'Defensive',
  evasive:    'Evasive',
};

// Short per-stance combat bonus, mirrors game/combat.py _STANCE_MULTIPLIERS / dodge chance.
const STANCE_BONUS_LABELS = {
  aggressive: '+30% ATTACK / -20% DEFENSE',
  defensive:  '-20% ATTACK / +30% DEFENSE',
  evasive:    '-15% ATTACK / 25% dodge',
};

const STANCE_ORDER = ['aggressive', 'defensive', 'evasive'];

function nextStance(current) {
  const idx = STANCE_ORDER.indexOf(current);
  if (idx < 0) return DEFAULT_STANCE;
  return STANCE_ORDER[(idx + 1) % STANCE_ORDER.length];
}

export { DEFAULT_STANCE, STANCE_LABELS, STANCE_BONUS_LABELS, STANCE_ORDER, nextStance };
