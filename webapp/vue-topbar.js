'use strict';

/* First real Vue component of the incremental port: the topbar ship stats (hull + energy).
 *
 * Mounts onto #topbar-ship-status and renders the hull/energy reactively from S.ship (via useS) and
 * the leaf modules used as composables — projection.js + game-time.js do the per-second client-side
 * energy projection (re-anchored when S.ship is reassigned by loadShip/SSE), exactly like the old
 * global projection. Because this replaces the #topbar-hull-text / #topbar-energy-text spans, the
 * legacy updateTopbarShipStats() naturally becomes a no-op (el(...) returns null), so the two paths
 * don't fight.
 */

import { createApp, ref, computed, watch } from 'vue';
import { useS } from './vue-state.js';
import { fmtNumber } from './format.js';
import { shipVisuallyTraveling } from './game-time.js';
import { shipEnergyRatePerSec, projectShipEnergy } from './projection.js';

function energyAnchor(s) {
  if (!s || !(s.battery_capacity > 0)) return null;
  const moving = shipVisuallyTraveling(s) && !s.paused_epoch_seconds;
  return { base: Number(s.energy || 0), atMs: Date.now(), rate: shipEnergyRatePerSec(s, moving), cap: Math.max(0, s.battery_capacity ?? 0) };
}

const Topbar = {
  setup() {
    const ship = useS('ship');
    let anchor = energyAnchor(ship.value);
    watch(ship, (s) => { anchor = energyAnchor(s); });

    // Per-second tick so the energy projection advances between ship snapshots.
    const now = ref(Date.now());
    setInterval(() => { now.value = Date.now(); }, 1000);

    const hullText = computed(() => {
      const s = ship.value;
      return s ? `${fmtNumber(Math.round(s.hp || 0))}/${fmtNumber(s.hull || 0)}` : '';
    });

    const energyText = computed(() => {
      now.value;                          // reactive dep: re-project each tick
      const s = ship.value;
      if (!s) return '';
      const cap = s.battery_capacity > 0 ? s.battery_capacity : 0;
      let energy = Math.round(s.energy || 0);
      if (anchor && anchor.rate !== 0) {
        energy = Math.round(projectShipEnergy(anchor.base, anchor.rate, anchor.atMs, anchor.cap, Date.now()));
      }
      return `${fmtNumber(energy)}/${fmtNumber(cap)}`;
    });

    return { hullText, energyText };
  },
  template: `
    <svg class="rts-icon" aria-hidden="true"><use href="#rts-ship"></use></svg>
    <span class="topbar-brand-text">{{ hullText }}</span>
    <svg class="rts-icon" aria-hidden="true"><use href="#rts-battery"></use></svg>
    <span class="topbar-brand-text">{{ energyText }}</span>
  `,
};

const host = document.getElementById('topbar-ship-status');
if (host) createApp(Topbar).mount(host);
