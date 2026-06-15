'use strict';

/* Deterministic galaxy graph layout — the single shared copy.
 *
 * The galaxy is a pure graph with no coordinates. Map geometry is derived only from each
 * node's id: the id maps to a point on a spiral-arm disk (id assigned to one of GALAXY_ARMS
 * arms winding outward), an evenly-filled round galaxy with the lowest ids (Doronzo) at the
 * center. It MUST match game/galaxy_layout.node_positions (game/galaxy_layout.py +
 * game/constants.py): the server wires each node to its nearest neighbors in space and weights
 * the edges by drawn distance on THIS layout, so any divergence breaks the travel graph.
 *
 * Pure functions of node ids — no DOM, no app imports (a leaf module), so the three.js scene
 * and the map controller share one copy.
 */

const GALAXY_ARMS = 4;            // must equal GALAXY_ARMS
const GALAXY_SWIRL = 1.7;         // log-spiral coefficient: angle gains SWIRL*ln(id) — must equal GALAXY_SWIRL
const GALAXY_DISK_SPACING = 60;   // radius coefficient: r = SPACING * sqrt(id)
const GALAXY_JITTER = 5.0;        // arm thickness ≈ this × disk spacing (CONSTANT, not radius-scaled); must equal GALAXY_JITTER

// Deterministic hash -> [0,1), so jittered positions are stable across sessions without being
// stored. Pure function of an integer (node id).
function hash01(n) {
  let h = Math.imul((n >>> 0) ^ 0x9e3779b9, 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// Each node id maps to its point on the phyllotaxis disk (+ jitter). A pure function of the id
// alone, so it never depends on which ids are present. Mirrors game/galaxy_layout.node_positions
// exactly so drawn distances match the wired edges.
function computeGraphLayout(nodeIds) {
  const out = {};
  if (!nodeIds.length) return out;
  const armBase = 2 * Math.PI / GALAXY_ARMS;
  for (const id of nodeIds) {
    // Logarithmic spiral: angle ∝ ln(id) (constant pitch → long sweeping arms at any size). Radius
    // stays ∝ sqrt(id) (uniform fill). MUST match game/galaxy_layout.node_positions.
    const a = (id % GALAXY_ARMS) * armBase + GALAXY_SWIRL * Math.log(id + 1.0);
    const r = GALAXY_DISK_SPACING * Math.sqrt(id + 0.5);
    // Jitter scales with the (constant) disk spacing, NOT the radius — keeps arm thickness constant so
    // the spiral holds its shape at any node count (radius-scaled jitter collapsed the disk at scale).
    const jx = (hash01(id * 2 + 1) - 0.5) * GALAXY_JITTER * GALAXY_DISK_SPACING;
    const jy = (hash01(id * 2 + 5) - 0.5) * GALAXY_JITTER * GALAXY_DISK_SPACING;
    out[id] = { x: Math.cos(a) * r + jx, y: Math.sin(a) * r + jy, z: 0 };
  }
  return out;
}

// Layout bounds via a single pass — Math.min(...) spreads the whole layout onto the call stack,
// which is slow and overflows for a galaxy of thousands of nodes. Returns null for an empty layout.
function computeLayoutBounds(layout) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const id in layout) {
    const v = layout[id];
    if (v.x < minX) minX = v.x;
    if (v.x > maxX) maxX = v.x;
    if (v.y < minY) minY = v.y;
    if (v.y > maxY) maxY = v.y;
  }
  if (minX === Infinity) return null;
  return { minX, rangeX: maxX - minX || 1, minY, rangeY: maxY - minY || 1, minZ: 0, rangeZ: 1 };
}

export { GALAXY_ARMS, GALAXY_SWIRL, GALAXY_DISK_SPACING, GALAXY_JITTER, hash01, computeGraphLayout, computeLayoutBounds };
