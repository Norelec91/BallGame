<script>
  // Topbar ship stats (hull + energy) — the first Svelte island of the incremental port. Reads the
  // shared S.ship via a Svelte store and projects energy per second using the leaf modules
  // (projection.js + game-time.js), re-anchored when S.ship is reassigned — matching the old global
  // projection. No <style>: it reuses the existing #topbar-ship-status CSS via the same classes.
  import { onMount } from 'svelte';
  import { sStore } from './store.js';
  import { fmtNumber } from '../lib/format.js';
  import { shipVisuallyTraveling } from '../lib/game-time.js';
  import { shipEnergyRatePerSec, projectShipEnergy } from '../lib/projection.js';

  const ship = sStore('ship');

  let anchor = null;
  function reanchor(s) {
    if (!s || !(s.battery_capacity > 0)) { anchor = null; return; }
    const moving = shipVisuallyTraveling(s) && !s.paused_epoch_seconds;
    anchor = { base: Number(s.energy || 0), atMs: Date.now(), rate: shipEnergyRatePerSec(s, moving), cap: Math.max(0, s.battery_capacity ?? 0) };
  }
  $: reanchor($ship);   // re-anchor whenever the ship object is reassigned

  let now = Date.now();
  onMount(() => {
    const t = setInterval(() => { now = Date.now(); }, 1000);   // per-second tick advances the projection
    return () => clearInterval(t);
  });

  $: hullText = $ship ? `${fmtNumber(Math.round($ship.hp || 0))}/${fmtNumber($ship.hull || 0)}` : '';
  $: energyText = (() => {
    now;                                  // reactive dep: re-project each tick
    const s = $ship;
    if (!s) return '';
    const cap = s.battery_capacity > 0 ? s.battery_capacity : 0;
    let energy = Math.round(s.energy || 0);
    if (anchor && anchor.rate !== 0) {
      energy = Math.round(projectShipEnergy(anchor.base, anchor.rate, anchor.atMs, anchor.cap, Date.now()));
    }
    return `${fmtNumber(energy)}/${fmtNumber(cap)}`;
  })();
</script>

<svg class="rts-icon" aria-hidden="true"><use href="#rts-ship"></use></svg>
<span class="topbar-brand-text">{hullText}</span>
<svg class="rts-icon" aria-hidden="true"><use href="#rts-battery"></use></svg>
<span class="topbar-brand-text">{energyText}</span>
