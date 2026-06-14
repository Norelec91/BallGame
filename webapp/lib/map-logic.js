'use strict';

/* Map logic (DOM-free) extracted from the old app-map.js — bundled, so it imports the engine directly
 * (no window.__ENGINE bridge). Holds the render-state mirror `_map` the three.js scene reads via
 * getState, the galaxy data load, the detectable-ships poll, the pick-radius math, and moveShipTo
 * (also used by MyPlanets.svelte). Map.svelte owns the scene/loop + all rendering. */

import {
  S, RT, api, noteOwnerColors, syncShipTravelAnimation, getVisibleShips,
  createTravelAnim, refreshMissionObjective, showTopAlert, clearTopAlert, withBtn,
  shipVisuallyTraveling,
} from './app-core.js';
import { computeGraphLayout, computeLayoutBounds } from './galaxy-layout.js';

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
  bounds: null,
  pathRequestFor: null,
  dirty: true,
  layoutSig: null,
};

export function mapOnboardingNodeId() {
  const [kind, nodeId] = String(S.missionObjective?.action || '').split(':');
  return kind === 'map' && nodeId ? Number(nodeId) : null;
}

export function mapOnboardingPlanet() {
  const nodeId = mapOnboardingNodeId();
  return nodeId ? S.planets.find((p) => Number(p.node_id) === nodeId) : null;
}

export function blocksOnboardingReturnToCapital(item) {
  const targetNodeId = mapOnboardingNodeId();
  const itemNodeId = item?.node_id ?? item?.id;
  return !!(
    targetNodeId &&
    item?.is_capital &&
    item.owner_id === S.player?.id &&
    shipVisuallyTraveling(S.ship) &&
    Number(S.ship.destination_node_id) === Number(targetNodeId) &&
    Number(itemNodeId) !== Number(targetNodeId)
  );
}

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

export async function reloadMapData() {
  const [planetsData, edgesData, nodesData] = await Promise.all([
    api('GET', '/planets/map'), api('GET', '/planets/connections'), api('GET', '/nodes/'),
  ]);
  S.planets = planetsData.planets || [];
  noteOwnerColors(S.planets);
  const allNodes = nodesData.nodes || [];
  const planetNodeIds = new Set(S.planets.map((p) => p.node_id));
  S.otherNodes = allNodes.filter((n) => !planetNodeIds.has(n.id) && n.type !== 'planet');
  S.edges = edgesData.edges || [];

  const nodeIds = allNodes.length ? allNodes.map((n) => n.id) : S.planets.map((p) => p.node_id);
  let maxId = 0;
  for (const id of nodeIds) { if (id > maxId) maxId = id; }
  const layoutSig = `${nodeIds.length}|${maxId}`;
  if (layoutSig !== _map.layoutSig || !_map.bounds) {
    const layout = computeGraphLayout(nodeIds);
    _map.nodeCoords = layout;
    S.nodeCoords = layout;
    const bounds = computeLayoutBounds(layout);
    if (bounds) _map.bounds = bounds;
    _map.layoutSig = layoutSig;
  }
  const layout = _map.nodeCoords;
  for (const p of S.planets) { const c = layout[p.node_id]; if (c) { p.x = c.x; p.y = c.y; p.z = 0; } }
  for (const n of S.otherNodes) { const c = layout[n.id]; if (c) { n.x = c.x; n.y = c.y; n.z = 0; } }

  _map.nodeOwnerMap = {};
  for (const p of S.planets) { if (p.node_id && p.owner_id) _map.nodeOwnerMap[p.node_id] = p.owner_id; }

  if (S.ship) syncShipTravelAnimation(S.ship);
  refreshVisibleShips();
  _map.dirty = true;
}

export async function refreshVisibleShips() {
  try {
    _map.visibleShipsFetchedAt = Date.now();
    S.mapVisibleShips = await getVisibleShips();
    _map.dirty = true;
  } catch { /* keep previous set on transient failure */ }
}

// Plot a course to a planet/node. DOM-free (the optional button is disabled via withBtn by the caller).
export async function moveShipTo(dest, btn = null) {
  if (!S.ship) return;
  if (blocksOnboardingReturnToCapital(dest)) {
    showTopAlert('info', 'First voyage already plotted. Reach the colony before returning home.');
    return;
  }
  clearTopAlert();
  await withBtn(btn, async () => {
    const destNodeId = dest.node_id ?? dest.id;
    const result = await api('POST', `/ships/${S.ship.id}/move`, { destination_node_id: destNodeId });
    // TEMP DIAGNOSTIC: surface the server's move ETAs + the ship's engine speed so we can tell whether
    // the re-route ETA is computed without the speed bonus (server) or it's a display issue. Remove after.
    try { showTopAlert('info', `DBG hop=${result.eta_seconds}s tot=${result.total_eta_seconds}s srvSpd=${result.dbg_speed} fieldSpd=${S.ship?.engine_speed ?? '?'} hops=${result.hops}`); } catch (_) {}
    S.ship.serverPath = result.path && result.path.length ? result.path : null;
    if (result.current_node_id && result.current_node_id !== S.ship.current_node_id) {
      const fromCoords = _map.nodeCoords[result.current_node_id];
      if (fromCoords) { S.ship.x = fromCoords.x; S.ship.y = fromCoords.y; S.ship.z = fromCoords.z; }
      S.ship.current_node_id = result.current_node_id;
    }
    S.ship.dest_x = dest.x; S.ship.dest_y = dest.y; S.ship.dest_z = dest.z;
    S.ship.destination_node_id = result.destination_node_id;
    S.ship.next_hop_node_id = result.next_hop_node_id;
    S.ship.arrival_epoch_seconds = result.arrival_epoch_seconds;
    S.ship.departure_epoch_seconds = result.departure_epoch_seconds;
    S.ship.final_arrival_epoch_seconds = result.final_arrival_epoch_seconds;
    RT.travelAnim = createTravelAnim(S.ship, result.eta_seconds);
    S.currentPlanet = null;
    _map.selected = null;
    _map.dirty = true;
    refreshMissionObjective().catch(() => {});
  });
}
