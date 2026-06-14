'use strict';

/* Screen-space declutter helpers for the galaxy map — Google-Maps-style label collision avoidance,
 * importance priority, zoom-progressive ship clustering, and eased fades.
 *
 * Pure functions: no DOM, no three.js, no app imports. It lives in the loose stage/ cluster (served
 * unbundled) because its only consumer is the loose galaxy-scene.js; keeping it here avoids a
 * duplicate copy in the Svelte bundle. Still a framework-agnostic leaf — trivially unit-testable.
 */

// ── label collision layout ──────────────────────────────────────────────────────
// Greedy, priority-first placement. `candidates` are screen-space boxes:
//   { id, left, top, w, h, priority }   (left/top in CSS px, higher priority wins)
// Returns a Set of ids that should be shown; a candidate is dropped when its padded box overlaps a
// box already placed by a higher-priority candidate. n is small (viewport-culled + zoom-gated), so a
// plain O(n²) sweep is fine.
export function layoutLabels(candidates, opts = {}) {
  const pad = opts.padding ?? 2;
  const sorted = candidates.slice().sort((a, b) => b.priority - a.priority);
  const placed = [];                 // {x0,y0,x1,y1}
  const shown = new Set();
  for (const c of sorted) {
    const x0 = c.left - pad, y0 = c.top - pad, x1 = c.left + c.w + pad, y1 = c.top + c.h + pad;
    let clash = false;
    for (const r of placed) {
      if (x0 < r.x1 && x1 > r.x0 && y0 < r.y1 && y1 > r.y0) { clash = true; break; }
    }
    if (clash) continue;
    placed.push({ x0, y0, x1, y1 });
    shown.add(c.id);
  }
  return shown;
}

// ── zoom-progressive ship clustering ─────────────────────────────────────────────
// At low zoom, ships at a node collapse into one badge once they reach `baseMin`. As the scale grows
// the effective threshold rises so clusters dissolve into individual ships; past CLUSTER_SPLIT_FULL
// nothing clusters. `scale` is galaxy-scene's getScale() (1.0 == whole-galaxy fit).
export const CLUSTER_SPLIT_START = 3;    // scale where clusters begin to dissolve
export const CLUSTER_SPLIT_FULL = 9;     // scale at/after which ships are always individual

export function clusterMinForScale(scale, baseMin = 4) {
  if (scale >= CLUSTER_SPLIT_FULL) return Infinity;     // zoomed in: never cluster
  if (scale <= CLUSTER_SPLIT_START) return baseMin;     // zoomed out: cluster aggressively
  const t = (scale - CLUSTER_SPLIT_START) / (CLUSTER_SPLIT_FULL - CLUSTER_SPLIT_START);
  return Math.round(baseMin + t * 24);                  // threshold climbs out of reach → dissolves
}

// ── eased opacity step ────────────────────────────────────────────────────────────
// Move `cur` toward `target` (0..1) frame-rate-independently. `rate` ~ steps per second; snaps when
// within 0.01 so labels settle and can be parked at display:none.
export function opacityToward(cur, target, dt, rate = 12) {
  if (cur === target) return target;
  const k = 1 - Math.exp(-rate * Math.max(0, dt || 0));
  const next = cur + (target - cur) * k;
  return Math.abs(next - target) < 0.01 ? target : next;
}

// Linear fade-in ramp as the camera zooms past a threshold: 0 below (lo - band), 1 at/after lo.
export function rampUp(value, lo, band) {
  const b = band || Math.max(0.3, lo * 0.25);
  const t = (value - (lo - b)) / b;
  return t < 0 ? 0 : t > 1 ? 1 : t;
}
