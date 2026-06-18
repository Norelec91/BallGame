'use strict';

/* Full-local galaxy graph store (leaf — no app/DOM imports; takes `api` as a parameter).
 *
 * The galaxy TOPOLOGY is static (changes only when planets are added/removed), so it's downloaded ONCE
 * and cached in IndexedDB keyed by a server topology `version`. Node positions are NOT stored — the client
 * derives them from the id (galaxy-layout.computeGraphLayout). Pan/zoom then never touch the network; only
 * live ownership (kept fresh via SSE) and on-demand planet detail remain dynamic.
 *
 * This module owns just the load/cache plumbing (IndexedDB + version-gated fetch). The map layer
 * (map-logic.js) turns the returned graph + ownership into the scene's working state.
 */

const DB_NAME = 'ballgame-galaxy';
const STORE = 'graph';
const GRAPH_KEY = 'graph';

function _open() {
  return new Promise((resolve) => {
    let req;
    try { req = indexedDB.open(DB_NAME, 1); } catch { resolve(null); return; }
    req.onupgradeneeded = () => { try { req.result.createObjectStore(STORE); } catch { /* exists */ } };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}

async function _idbGet(key) {
  const db = await _open();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const g = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
      g.onsuccess = () => resolve(g.result || null);
      g.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}

async function _idbPut(key, val) {
  const db = await _open();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const t = db.transaction(STORE, 'readwrite');
      t.objectStore(STORE).put(val, key);
      t.oncomplete = () => resolve();
      t.onerror = () => resolve();
    } catch { resolve(); }
  });
}

// The static graph { version, nodes, edges }: served from IndexedDB when the cached version matches the
// server's, otherwise downloaded once and cached. Falls back to a direct download if IndexedDB is
// unavailable (private mode, etc.).
export async function fetchGraph(api) {
  let serverVersion = null;
  try { serverVersion = (await api('GET', '/galaxy/version')).version; } catch { /* fall through */ }
  if (serverVersion) {
    const cached = await _idbGet(GRAPH_KEY);
    if (cached && cached.version === serverVersion) return cached;
  }
  const graph = await api('GET', '/galaxy/graph');   // { version, nodes, edges }
  if (graph && graph.version) _idbPut(GRAPH_KEY, graph);   // fire-and-forget cache for next session
  return graph;
}

// Live ownership snapshot as [ [node_id, owner_id], ... ] (owned planets only). Cheap; fetched at boot
// and re-synced on galaxy_updated, with per-planet deltas applied from SSE in between.
export async function fetchOwnership(api) {
  try { return (await api('GET', '/galaxy/ownership')).owners || []; } catch { return []; }
}

// Live appearance snapshot as [ [node_id, [atmosphere, temperature, grass, plants, trees, hue]], ... ] for
// every visible planet. Like ownership it rides OUTSIDE the cached static graph, so terraforms show on the
// map without a topology re-download; fetched at boot and re-synced, with per-planet SSE deltas in between.
export async function fetchAppearance(api) {
  try { return (await api('GET', '/galaxy/appearance')).appearance || []; } catch { return []; }
}

// Live sanctuary snapshot: node_ids of sanctuary planets. Like ownership/appearance it rides OUTSIDE the
// cached static graph, so sanctuary toggles show without a topology re-download; fetched at boot and resync.
export async function fetchSanctuaries(api) {
  try { return (await api('GET', '/galaxy/sanctuaries')).sanctuaries || []; } catch { return []; }
}

// Current server topology version (cheap), to decide whether a galaxy_updated means new nodes (re-download)
// or just ownership churn (re-sync only).
export async function fetchVersion(api) {
  try { return (await api('GET', '/galaxy/version')).version || null; } catch { return null; }
}
