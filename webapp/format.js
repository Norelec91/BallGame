'use strict';

/* Pure formatting / util helpers — no DOM, no app state, no imports (a leaf module). Shared by
 * app-core and the rest of the app, and ready to be imported directly by a future Vue port.
 */

function fmtNumber(value) {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n.toLocaleString() : String(value ?? '');
}

function formatLoot(loot) {
  return loot.length ? loot.map(l => `${l.item_name} ×${fmtNumber(l.quantity)}`).join(', ') : 'nothing';
}

function ts(epoch) {
  if (!epoch) return '';
  const d = new Date(epoch * 1000);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function eta(seconds) {
  if (seconds <= 0) return 'Arrived';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

function clamp01(value) {
  return Math.max(0, Math.min(1, value));
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function esc(str) {
  if (str == null) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function spinner() {
  return '<div class="spinner"></div>';
}

export { fmtNumber, formatLoot, ts, eta, clamp01, sleep, esc, spinner };
