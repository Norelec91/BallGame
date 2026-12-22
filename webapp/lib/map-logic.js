'use strict';

/* Map logic (DOM-free) extracted from the old app-map.js — bundled, so it imports the engine directly
 * (no window.__ENGINE bridge). Holds the render-state mirror `_map` the three.js scene reads via
 * getState, the galaxy data load, the detectable-ships poll, the pick-radius math, moveShipTo
 * (also used by MyPlanets.svelte), and the waypoint list + jump (also used by Ship.svelte).
 * Map.svelte owns the scene/loop + all rendering. */

import {
  S, RT, api, noteOwnerColors, syncShipTravelAnimation, getVisibleShips,
  createTravelAnim, clearTopAlert, withBtn, loadShip,
} from './app-core.js';
import { computeLayoutBounds } from './galaxy-layout.js';
import { fetchGraph, fetchOwnership, fetchVersion, fetchAppearance, fetchSanctuaries } from './galaxy-store.js';

export const GAIA_COLOR = '#ffffff';
export const MAP_VISIBLE_SHIPS_INTERVAL_MS = 4000;
export const GALAXY_RELOAD_DEBOUNCE_MS = 1500;
export const MAP_SHIP_CLUSTER_MIN = 4;

// Render-state mirror the scene reads (getState); not reactive — the loop's dirty flag drives redraws.
export const _map = {
  selected: null,
  path: [],
  shipArrivalRefreshing: false,
  visibleShipsFetchedAt: 0,
  nodeCoords: {},
  nodeOwnerMap: {},
  appearance: {},   // node_id -> { atmosphere, temperature, grass, plants, trees, hue } for in-map globes
  bounds: null,
  pathRequestFor: null,
  dirty: true,          // full geometry rebuild needed (data load)
  colorDirty: false,    // cheap in-place recolour needed (ownership change) — not a full rebuild
  graphVersion: null,   // topology version of the loaded local graph (galaxy-store)
};

// node_id -> the S.planets entry, so an SSE ownership delta recolours one planet in O(1).
let _planetByNode = new Map();

export function planetForNode(nodeId) {
  return S.planets.find((p) => Number(p.node_id) === Number(nodeId)) || null;
}

export function mapPickRadii() {
  const coarse = window.matchMedia?.('(pointer: coarse)').matches || window.innerWidth <= 640;
  return {
    planetDirect: coarse ? 12 : 10, planetPick: coarse ? 30 : 22,
    shipDirect: coarse ? 13 : 11, shipPick: coarse ? 30 : 22, clusterPick: coarse ? 34 : 26,
  };
}

// Build the node_id -> appearance map the dive globes skin from, out of the live snapshot rows
// [ [node_id, [atmosphere, temperature, grass, plants, trees, hue]], ... ].
function appearanceMap(rows) {
  const m = {};
  for (const [nid, a] of rows) m[nid] = { atmosphere: a[0], temperature: a[1], grass: a[2], plants: a[3], trees: a[4], hue: a[5] };
  return m;
}

// Load the WHOLE galaxy from the local store (IndexedDB-cached static graph + live ownership) and build
// the scene's working state. Positions are derived from the id, so nothing here is per-viewport — after
// this, pan/zoom never touch the network. Called once on engine start and again only when the topology
// version changes (new planets).
export async function reloadMapData() {
  const [graph, owners, appearance, sanctuaries] = await Promise.all([fetchGraph(api), fetchOwnership(api), fetchAppearance(api), fetchSanctuaries(api)]);
  const nodes = (graph && graph.nodes) || [];
  _map.graphVersion = (graph && graph.version) || null;

  const ownerMap = {};
  for (const [nid, oid] of owners) ownerMap[nid] = oid;
  // Sanctuary is a LIVE snapshot too (owner-toggled without a topology bump), not baked into the cached graph.
  const sanctSet = new Set(sanctuaries.map(Number));
  // In-map globe appearance is a LIVE snapshot (not baked into the cached graph), so terraforms show on the
  // map without a topology re-download: node_id -> [atmosphere,temperature,grass,plants,trees,hue].
  _map.appearance = appearanceMap(appearance);

  // Positions are stored server-side (space_nodes.x/y, relaxed for non-overlap) and shipped per node,
  // so the client draws them directly instead of recomputing the id formula (computeGraphLayout).
  const coords = {};
  for (const n of nodes) coords[n.id] = { x: n.x ?? 0, y: n.y ?? 0, z: 0 };
  _map.nodeCoords = coords;
  S.nodeCoords = coords;

  const planets = [], others = [];
  _planetByNode = new Map();
  for (const n of nodes) {
    const c = coords[n.id];
    const x = c ? c.x : 0, y = c ? c.y : 0;
    if (n.p) {
      const p = { id: n.pid, node_id: n.id, owner_id: ownerMap[n.id] ?? null, is_capital: n.c === 1, is_sanctuary: sanctSet.has(Number(n.id)), name: n.name, x, y, z: 0 };
      planets.push(p);
      _planetByNode.set(n.id, p);
    } else {
      others.push({ id: n.id, type: 'node', name: n.name, x, y, z: 0 });
    }
  }
  S.planets = planets;
  S.otherNodes = others;
  S.edges = (graph && graph.edges) || [];   // [[a, b], ...] — buildEdges reads e[0]/e[1]
  noteOwnerColors(S.planets);
  _map.nodeOwnerMap = ownerMap;
  const bounds = computeLayoutBounds(coords);
  if (bounds) _map.bounds = bounds;

  if (S.ship) syncShipTravelAnimation(S.ship);
  refreshVisibleShips();
  _map.dirty = true;
}

// Apply a single SSE ownership delta (node conquered/claimed): recolour one planet in place, no reload.
export function applyOwnership(nodeId, ownerId) {
  const nid = Number(nodeId);
  _map.nodeOwnerMap[nid] = ownerId ?? null;
  const p = _planetByNode.get(nid);
  if (p) p.owner_id = ownerId ?? null;
  _map.colorDirty = true;   // recolour in place — no full geometry rebuild
}

// Apply an SSE sanctuary toggle ('planet' delta) to the local planet ref so the map/badge reflect it
// without a full reload. (S.planets entries and _planetByNode share the same object.)
export function applySanctuary(nodeId, on) {
  const p = _planetByNode.get(Number(nodeId));
  if (p) p.is_sanctuary = !!on;
  _map.colorDirty = true;
}

// Apply an SSE 'planet' appearance delta (terraform/bio) for one of your planets, so its in-map globe
// re-skins without a reload. The caller busts the engine's dive cache (clearDiveCache) afterward.
export function applyAppearance(nodeId, data) {
  _map.appearance[Number(nodeId)] = {
    atmosphere: data.atmosphere || 0, temperature: data.temperature || 0,
    grass: data.grass || 0, plants: data.plants || 0, trees: data.trees || 0, hue: data.hue ?? null,
  };
  _map.colorDirty = true;   // triggers a re-render (the globe re-skins via the cleared dive cache)
}

// Re-sync the live snapshots that ride outside the cached graph (ownership + sanctuary + appearance) —
// used on galaxy_updated when the topology hasn't changed (owners churned, or sanctuaries / terraform /
// bio changed by others). Appearance is a live snapshot too, so it must be resynced here or in-map globes
// stay stale until a topology bump; the caller busts the dive cache after this so they re-skin.
export async function resyncOwnership() {
  const [owners, appearance, sanctuaries] = await Promise.all([fetchOwnership(api), fetchAppearance(api), fetchSanctuaries(api)]);
  const ownerMap = {};
  for (const [nid, oid] of owners) ownerMap[nid] = oid;
  _map.nodeOwnerMap = ownerMap;
  _map.appearance = appearanceMap(appearance);
  const sanctSet = new Set(sanctuaries.map(Number));
  for (const [nid, p] of _planetByNode) { p.owner_id = ownerMap[nid] ?? null; p.is_sanctuary = sanctSet.has(Number(nid)); }
  _map.colorDirty = true;   // recolour in place (also rebuilds sanctuary stars) — no full geometry rebuild
}

// galaxy_updated: cheap version check — if the topology grew (new planets) re-download the graph,
// otherwise just re-sync ownership. Avoids rebuilding the whole local graph on every conquest/tick.
export async function onGalaxyUpdated() {
  const v = await fetchVersion(api);
  if (v && v !== _map.graphVersion) await reloadMapData();
  else await resyncOwnership();
}

export async function refreshVisibleShips() {
  try {
    _map.visibleShipsFetchedAt = Date.now();
    S.mapVisibleShips = await getVisibleShips();
    _map.dirty = true;
  } catch { /* keep previous set on transient failure */ }
}

// The player's waypoints (virtual defaults first, then saved ones) into S.waypoints, which the map rings
// and the Ship screen's list both read. On failure it throws and S.waypoints keeps the previous list.
export async function loadWaypoints() {
  S.waypoints = (await api('GET', '/waypoints')) || [];
  return S.waypoints;
}

// Jump the ship to one of its waypoints (the caller confirms first: a jump cannot be undone). Returns true
// once the server accepted it; errors propagate to the caller. A charged jump (JUMP_CHARGE_SECS > 0) is
// finalized by the map's jump watch; an instant one has already landed, so the map recenters on the ship.
export async function jumpShipTo(nodeId) {
  if (!S.ship?.id) return false;
  await api('POST', `/ships/${S.ship.id}/jump`, { node_id: nodeId });
  await loadShip();
  RT.recenterOnShip = true;
  return true;
}

// Plot a course to a planet/node. DOM-free (the optional button is disabled via withBtn by the caller).
export async function moveShipTo(dest, btn = null) {
  if (!S.ship) return;
  clearTopAlert();
  await withBtn(btn, async () => {
    const destNodeId = dest.node_id ?? dest.id;
    const result = await api('POST', `/ships/${S.ship.id}/move`, { destination_node_id: destNodeId });
    S.ship.serverPath = result.path && result.path.length ? result.path : null;
    if (result.current_node_id && result.current_node_id !== S.ship.current_node_id) {
      const fromCoords = _map.nodeCoords[result.current_node_id];
      if (fromCoords) { S.ship.x = fromCoords.x; S.ship.y = fromCoords.y; S.ship.z = fromCoords.z; }
      S.ship.current_node_id = result.current_node_id;
    }
    // Destination coords come from the map's node positions (keyed by node id), NOT from the selection
    // object: post-refactor the selection (planetForNode / GET /planets/{id}) carries no x/y, so reading
    // dest.x left dest_x/dest_y undefined and shipVisuallyTraveling() (dest_x != null) failed → no ETA.
    const destCoords = _map.nodeCoords[result.destination_node_id];
    if (destCoords) { S.ship.dest_x = destCoords.x; S.ship.dest_y = destCoords.y; S.ship.dest_z = destCoords.z ?? 0; }
    else { S.ship.dest_x = dest.x; S.ship.dest_y = dest.y; S.ship.dest_z = dest.z; }
    S.ship.destination_node_id = result.destination_node_id;
    S.ship.next_hop_node_id = result.next_hop_node_id;
    S.ship.arrival_epoch_seconds = result.arrival_epoch_seconds;
    S.ship.departure_epoch_seconds = result.departure_epoch_seconds;
    S.ship.final_arrival_epoch_seconds = result.final_arrival_epoch_seconds;
    RT.travelAnim = createTravelAnim(S.ship, result.eta_seconds);
    S.currentPlanet = null;
    _map.selected = null;
    _map.dirty = true;
  });
}
