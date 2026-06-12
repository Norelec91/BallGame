'use strict';

/* Combat-stance model: the three stances, their labels and bonus strings, the cycle order, and the
 * toggle-button HTML. Depends only on app-state (S.ship). The DOM wiring (wireStanceButton) stays in
 * app-core. A leaf module.
 */

import { S } from './app-state.js';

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

// Combat-stance toggle for the player's OWN ship, shared by the ship recon view's ATTACK
// section and the planet detail's CONQUER section. `id`/`labelId` must be unique within the
// rendered view; the button reuses the .stance-btn styling (per-stance colored borders). The
// per-stance combat bonus is shown on a second line under the stance name.
function stanceButtonHtml(id, labelId, extraStyle = 'margin-top:8px') {
  const stance = S.ship?.stance || DEFAULT_STANCE;
  const style = extraStyle ? ` style="${extraStyle}"` : '';
  return `<button class="btn btn-ghost stance-btn" id="${id}" type="button" data-stance="${stance}" title="Set combat stance"${style}><span class="stance-btn-name">STANCE: <strong id="${labelId}">${STANCE_LABELS[stance] || STANCE_LABELS[DEFAULT_STANCE]}</strong></span><span class="stance-bonus">${STANCE_BONUS_LABELS[stance] || STANCE_BONUS_LABELS[DEFAULT_STANCE]}</span></button>`;
}

export { DEFAULT_STANCE, STANCE_LABELS, STANCE_BONUS_LABELS, STANCE_ORDER, nextStance, stanceButtonHtml };
