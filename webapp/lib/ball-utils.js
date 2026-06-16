'use strict';

/* Pure helpers for the coloured "ball" resources: display name, inventory quantity/id lookup, and an
 * affordability ETA string. No dependencies — a leaf module.
 */

function ballColorName(color) {
  const c = color || 'red';
  return `${c.charAt(0).toUpperCase()}${c.slice(1)}`;
}

function ballQty(items, color = 'red') {
  const type = `balls_${color}`;
  const label = `${color} ball`;
  return (items || [])
    .filter(item => item.type === type || String(item.name || '').toLowerCase().includes(label))
    .reduce((sum, item) => sum + (item.quantity || 0), 0);
}

function ballItemId(items, color = 'red') {
  const type = `balls_${color}`;
  const label = `${color} ball`;
  const item = (items || []).find(row =>
    row.type === type || String(row.name || '').toLowerCase().includes(label)
  );
  return item?.item_id ?? null;
}

function ballEtaToAfford(cost, have, ratePerSec) {
  if (have >= cost || ratePerSec <= 0) return null;
  const secs = Math.ceil((cost - have) / ratePerSec);
  if (secs < 60) return '<1m';
  if (secs < 3600) return `~${Math.ceil(secs / 60)}m`;
  if (secs < 86400) return `~${Math.ceil(secs / 3600)}h`;
  return `~${Math.ceil(secs / 86400)}d`;
}

export { ballColorName, ballQty, ballItemId, ballEtaToAfford };
