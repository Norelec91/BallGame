'use strict';

/* Map logic (DOM-free) extracted from the old app-map.js — bundled, so it imports the engine directly
 * (no window.__ENGINE bridge). Holds the render-state mirror `_map` the three.js scene reads via
 * getState, the galaxy data load, the detectable-ships poll, the pick-radius math, and moveShipTo
 * (also used by MyPlanets.svelte). Map.svelte owns the scene/loop + all rendering. */

import {
  S, RT, api, noteOwnerColors, syncShipTravelAnimation, getVisibleShips,
  createTravelAnim, clearTopAlert, withBtn,
} from './app-core.js';
import { computeLayoutBounds } from './galaxy-layout.js';
import { fetchGraph, fetchOwnership, fetchVersion } from './galaxy-store.js';

export const GAIA_COLOR = '#ffffff';
export const MAP_VISIBLE_SHIPS_INTERVAL_MS = 4000;
export const GALAXY_RELOAD_DEBOUNCE_MS = 1500;
export const MAP_SHIP_CLUSTER_MIN = 4;

// Render-state mirror the scene reads (getState); not reactive — the loop's dirty flag drives redraws.
export const _map = {
  selected: null,
  path: [],
  shipRoute: [],          // authoritative remaining route (node ids) for the OWN ship, from the server's
                          // /path; the scene (buildRoute) draws this instead of a per-ship field, and
                          // refreshShipRoute keeps it in sync so the dashed route can't go stale/blank.
  shipRouteDest: null,    // destination_node_id the shipRoute was fetched for (refetch trigger)
  shipRouteFetching: false,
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

// Load the WHOLE galaxy from the local store (IndexedDB-cached static graph + live ownership) and build
// the scene's working state. Positions are derived from the id, so nothing here is per-viewport — after
// this, pan/zoom never touch the network. Called once on engine start and again only when the topology
// version changes (new planets).
export async function reloadMapData() {
  const [graph, owners] = await Promise.all([fetchGraph(api), fetchOwnership(api)]);
  const nodes = (graph && graph.nodes) || [];
  _map.graphVersion = (graph && graph.version) || null;

  const ownerMap = {};
  for (const [nid, oid] of owners) ownerMap[nid] = oid;
  // In-map globe appearance rides in the graph node's `ap` = [atmosphere,temperature,grass,plants,trees,hue].
  const appMap = {};
  for (const n of nodes) { const a = n.ap; if (a) appMap[n.id] = { atmosphere: a[0], temperature: a[1], grass: a[2], plants: a[3], trees: a[4], hue: a[5] }; }
  _map.appearance = appMap;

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
      const p = { id: n.pid, node_id: n.id, owner_id: ownerMap[n.id] ?? null, is_capital: n.c === 1, name: n.name, x, y, z: 0 };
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

// Apply an SSE 'planet' appearance delta (terraform/bio) for one of your planets, so its in-map globe
// re-skins without a reload. The caller busts the engine's dive cache (clearDiveCache) afterward.
export function applyAppearance(nodeId, data) {
  _map.appearance[Number(nodeId)] = {
    atmosphere: data.atmosphere || 0, temperature: data.temperature || 0,
    grass: data.grass || 0, plants: data.plants || 0, trees: data.trees || 0, hue: data.hue ?? null,
  };
  _map.colorDirty = true;   // triggers a re-render (the globe re-skins via the cleared dive cache)
}

// Re-sync the whole ownership snapshot (cheap, ints only) — used on galaxy_updated when the topology
// hasn't changed (only owners churned).
export async function resyncOwnership() {
  const owners = await fetchOwnership(api);
  const ownerMap = {};
  for (const [nid, oid] of owners) ownerMap[nid] = oid;
  _map.nodeOwnerMap = ownerMap;
  for (const [nid, p] of _planetByNode) p.owner_id = ownerMap[nid] ?? null;
  _map.colorDirty = true;   // recolour in place — no full geometry rebuild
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

// Monotonic token so a stale in-flight /path response can't clobber a newer route (a redirect's move seed,
// or a later refetch). Mirrors the preview line's pathRequestFor guard. Bumped by moveShipTo too.
let _shipRouteReq = 0;

// Keep _map.shipRoute — the authoritative remaining route the scene draws for the OWN ship — in sync with
// the server's /path (preview_route), the single reliable source. It replaces the old per-ship `serverPath`
// field, which loadShip blanked on every hop and the SSE tick never refreshed, so the dashed route kept
// truncating to a single segment (or vanishing). Self-throttling: a known route stays valid as hops advance
// (buildRoute re-anchors via indexOf), so we refetch ONLY when the destination changes or the ship's current
// node falls off the route (a server reroute). It never blanks the route mid-travel.
export async function refreshShipRoute() {
  const ship = S.ship;
  if (!ship || !(ship.arrival_epoch_seconds > 0) || ship.destination_node_id == null || ship.current_node_id == null) {
    if (_map.shipRoute.length) { _map.shipRoute = []; _map.shipRouteDest = null; }
    return;
  }
  const dest = ship.destination_node_id;
  const onRoute = _map.shipRoute.length > 0 && _map.shipRoute.indexOf(ship.current_node_id) >= 0;
  if (dest === _map.shipRouteDest && onRoute) return;   // existing route still describes where the ship is
  if (_map.shipRouteFetching) return;
  _map.shipRouteFetching = true;
  const req = ++_shipRouteReq;
  const shipId = ship.id;
  console.log('[route-refetch-dbg] FETCH', { dest, prevDest: _map.shipRouteDest, onRoute, cur: ship.current_node_id, prevRoute: _map.shipRoute.slice() });
  try {
    const r = await api('GET', `/ships/${shipId}/path/${dest}`);
    // Drop a stale response: a newer move/refresh superseded this request, or the ship/destination changed
    // while it was in flight. Without this, a late reply overwrites a fresh move seed with an old route.
    const applied = (req === _shipRouteReq && S.ship && S.ship.id === shipId && S.ship.destination_node_id === dest);
    console.log('[route-refetch-dbg] GOT', { gotPath: r.path, applied, reqStillLatest: req === _shipRouteReq, shipDestNow: S.ship && S.ship.destination_node_id });
    if (applied) {
      _map.shipRoute = (r.path && r.path.length) ? r.path : [];
      _map.shipRouteDest = dest;
    }
  } catch { /* keep the previous route on a transient failure; the loop retries next frame */ }
  finally { _map.shipRouteFetching = false; }
}

// Plot a course to a planet/node. DOM-free (the optional button is disabled via withBtn by the caller).
export async function moveShipTo(dest, btn = null) {
  if (!S.ship) return;
  clearTopAlert();
  await withBtn(btn, async () => {
    const destNodeId = dest.node_id ?? dest.id;
    const result = await api('POST', `/ships/${S.ship.id}/move`, { destination_node_id: destNodeId });
    console.log('[move-dbg]', { resultPath: result.path, resCur: result.current_node_id, resNext: result.next_hop_node_id, resDest: result.destination_node_id, shipCurBefore: S.ship.current_node_id, shipArrivalBefore: S.ship.arrival_epoch_seconds });
    // Seed the authoritative remaining route from the move response so the dashed line is correct
    // immediately; the engine's refreshShipRoute keeps it in sync afterward (no per-ship serverPath).
    // Bump the request token so any in-flight refreshShipRoute fetch (for the pre-redirect state) is
    // dropped on arrival instead of clobbering this fresh seed.
    _shipRouteReq++;
    _map.shipRoute = result.path && result.path.length ? result.path : [];
    _map.shipRouteDest = result.destination_node_id;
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
