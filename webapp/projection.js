'use strict';

/* Pure projections of time-accrued game state.
 *
 * Ship battery energy and planet ball production accrue continuously
 * server-side; between the 30s tick / SSE snapshots the client projects them
 * from the last authoritative anchor so the UI stays live. These functions are
 * DOM-free and side-effect-free — they take primitives plus the current epoch
 * (`now`, ms) and return a value — so today's interval timers can keep calling
 * them and a future Vue port can bind them as `computed`. Callers round/floor
 * for display; the raw value is returned here. This module imports nothing from
 * the app (it is a leaf), like app-state.js.
 */

// Net battery change per second for a ship. `moving` means visually traveling
// and not stranded (paused); the caller computes it (it depends on app-core's
// travel helpers, which this leaf module must not import).
function shipEnergyRatePerSec(s, moving) {
  const consumption = moving ? (s.energy_consumption_moving ?? 0) : (s.energy_consumption_idle ?? 0);
  return (s.generator_production ?? 0) - consumption;
}

// Battery energy projected from a snapshot, clamped to [0, cap]. Unrounded.
function projectShipEnergy(base, ratePerSec, atMs, cap, now) {
  return Math.max(0, Math.min(cap, base + ratePerSec * (now - atMs) / 1000));
}

// Native (home-grown) balls on a planet projected from a snapshot, floored to
// whole balls and capped at `cap`. Mirrors the original expression exactly
// (no lower clamp): production is positive, so the count only grows.
function projectPlanetNativeBalls(base, ratePerSec, atMs, cap, now) {
  return Math.min(cap, Math.floor(base + ratePerSec * (now - atMs) / 1000));
}

export { shipEnergyRatePerSec, projectShipEnergy, projectPlanetNativeBalls };
