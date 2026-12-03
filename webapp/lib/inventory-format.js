'use strict';

/* Inventory / coloured-ball display helpers: the HTML swatch, ball-colour detection from an item
 * name, and item-name rendering. Returns HTML strings (no DOM mutation); depends only on format.esc
 * — a leaf module.
 */

import { esc } from './format.js';

function ballColorSwatch(color, cls = '') {
  const c = color || 'red';
  const extra = cls ? ` ${cls}` : '';
  const label = `${String(c).charAt(0).toUpperCase()}${String(c).slice(1)} ball`;
  return `<span class="ball-swatch ball-${esc(c)}${extra}" role="img" aria-label="${esc(label)}" title="${esc(label)}"></span>`;
}
function ballColorEmoji(color) {
  return ballColorSwatch(color);
}
const INVENTORY_BALL_EMOJI_COLORS = [
  ['🔴', 'red'],
  ['🟡', 'yellow'],
  ['🟠', 'orange'],
  ['🔵', 'blue'],
  ['🟢', 'green'],
  ['🟣', 'purple'],
  ['🔘', 'gray'],
  ['🟤', 'brown'],
  ['⚪', 'white'],
  ['⚫', 'black'],
];
const INVENTORY_BALL_LABELS = {
  red: 'Red Ball',
  yellow: 'Yellow Ball',
  orange: 'Orange Ball',
  blue: 'Blue Ball',
  green: 'Green Ball',
  purple: 'Purple Ball',
  gray: 'Gray Ball',
  brown: 'Brown Ball',
  white: 'White Ball',
  black: 'Black Ball',
};
const BALL_COLORS = ['gray', 'red', 'yellow', 'orange', 'blue', 'green', 'brown', 'white', 'black', 'purple'];
function inventoryItemBallColor(name) {
  const raw = String(name || '');
  const found = INVENTORY_BALL_EMOJI_COLORS.find(([emoji]) => raw.includes(emoji));
  if (found) return found[1];
  const normalized = raw.toLowerCase().trim();
  const direct = Object.keys(INVENTORY_BALL_LABELS).find(color => normalized === `${color} ball` || normalized === `${color}ball`);
  return direct || null;
}
function renderInventoryItemName(name) {
  const raw = String(name || '');
  const color = inventoryItemBallColor(raw);
  if (color) {
    return `<span>${esc(INVENTORY_BALL_LABELS[color])}</span>${ballColorSwatch(color, 'inventory-ball')}`;
  }
  let cleaned = raw;
  INVENTORY_BALL_EMOJI_COLORS.forEach(([emoji]) => { cleaned = cleaned.split(emoji).join(''); });
  cleaned = cleaned.replace(/\s+/g, ' ').trim();
  return `<span>${esc(cleaned || 'Item')}</span>`;
}

// Structured (HTML-free) form of renderInventoryItemName: { label, ballColor } so Svelte components can
// render the name + swatch declaratively.
function inventoryItemDisplay(name) {
  const raw = String(name || '');
  const color = inventoryItemBallColor(raw);
  if (color) return { label: INVENTORY_BALL_LABELS[color], ballColor: color };
  let cleaned = raw;
  INVENTORY_BALL_EMOJI_COLORS.forEach(([emoji]) => { cleaned = cleaned.split(emoji).join(''); });
  cleaned = cleaned.replace(/\s+/g, ' ').trim();
  return { label: cleaned || 'Item', ballColor: null };
}

export { ballColorSwatch, ballColorEmoji, BALL_COLORS, inventoryItemBallColor, renderInventoryItemName, inventoryItemDisplay };
