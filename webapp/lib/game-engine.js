'use strict';

/* Client game engine — the persistent 3D "world".
 *
 * Phase A of the Unity-style cutover: this module owns the galaxy scene + the single render loop + the
 * pan/zoom input surface, created ONCE (lazily, on first map visit) and kept alive across navigation
 * (the old per-screen create/destroy in Map.svelte is gone). The server stays authoritative — the
 * engine only visualizes S (fed by REST/SSE); it never runs game rules.
 *
 * It's an application-layer module (imports app-core + map-logic + the loose galaxy-scene), NOT a leaf.
 * The three.js scene file is kept external by vite.config.js, so the dynamic import resolves at runtime
 * relative to the served bundle in webapp/svelte-dist/ — hence the '../galaxy-scene.js' specifier (same
 * convention Map.svelte used).
 *
 * The HUD (Map.svelte for now) plugs into the loop via onFrame(cb) and reads the live selection from
 * S.worldSelection; pan/zoom/tap and camera ownership live here.
 */

import {
  S, api, playerColor, serverNowEpoch,
  travelAnimComplete, refreshShipHop, loadShip, GAME, onSSEEvent,
} from './app-core.js';
import {
  _map, reloadMapData, refreshVisibleShips, mapPickRadii, planetForNode, moveShipTo,
  applyOwnership, applyAppearance, applySanctuary, onGalaxyUpdated,
  GAIA_COLOR, MAP_SHIP_CLUSTER_MIN, MAP_VISIBLE_SHIPS_INTERVAL_MS, GALAXY_RELOAD_DEBOUNCE_MS,
} from './map-logic.js';
import { storeOf } from './app-state.js';

const cssVar = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

let scene = null;
let inputEl = null;
let raf = null;
let _loopErrLogged = false;    // log a render-loop exception once (then keep the loop alive)
let _starting = null;          // in-flight ensureEngine() promise (idempotent)
let _mode = 'overview';        // 'overview' (galaxy) | 'planet' (the dived globe) — see dive()/surface()
let _paused = false;           // freeze the galaxy while a non-spatial HUD screen is up (see route sub)
const _frameCbs = new Set();   // HUD per-frame hooks (eta/recenter/marker)
let _hudInset = 0;             // bottom px covered by the HUD panel; frame moves aim above it

// ── world context follows the route ──────────────────────────────────────────
// Only the map shows the live galaxy and the planet shows the dived globe; on every other screen the
// world is frozen (perf) and a CSS scrim dims it behind the HUD (body.world-dimmed), with login fully
// hiding it (body.world-hidden). Subscribing here (not from app-core's _doNavigate) keeps the engine
// off app-core's import path — no cycle.
storeOf('route').subscribe((route) => {
  if (!route) return;
  // Only the MAP shows the live galaxy. The planet screen shows the dived globe (a separate stage view)
  // through its transparent slot, so the canvas must stay visible there (worldClear) — but the galaxy
  // itself must NOT render, or it shows behind the planet's loading/error states. Every other screen
  // freezes the world and a CSS scrim dims it (body.world-dimmed); login fully hides it (world-hidden).
  const showGalaxy = route === 'map';
  // Canvas revealed (#main left transparent) so a stage view shows through: galaxy on map, dived globe on
  // planet, and the modular-ship paperdoll on ship (ship-viewer.js draws into its transparent slot). The
  // galaxy stays paused on ship/planet (showGalaxy false) — only the slot view draws.
  const worldClear = route === 'map' || route === 'planet' || route === 'ship';
  _paused = !showGalaxy;
  if (document.body) {
    document.body.classList.toggle('world-dimmed', !worldClear && route !== 'login');
    document.body.classList.toggle('world-hidden', route === 'login');
    // The transparent #world-input layer must never intercept taps off the galaxy map. Force it off
    // outside the map so a lingering enable — e.g. logging out straight from the map, where Map.svelte's
    // onDestroy is the only other place that clears it — can't leave it swallowing taps over the login
    // form (or any HUD screen). Map.svelte re-adds it on mount.
    if (route !== 'map') document.body.classList.remove('world-interactive');
  }
  _syncLoop();
  if (showGalaxy && scene) scene.redraw();
  // Leaving the map: wipe the galaxy's last frame so it doesn't linger behind the planet globe / HUD
  // (the planet stage view redraws its own slot on top; dimmed screens cover it anyway).
  else if (scene && scene.clear) scene.clear();
});

// ── input surface ────────────────────────────────────────────────────────────
// A persistent, full-viewport transparent layer that captures world pan/zoom/tap. It sits just above
// the WebGL canvas (z-index:-1) and below the DOM UI; HUD panels with content capture their own taps.
function _ensureInputLayer() {
  if (inputEl) return inputEl;
  inputEl = document.createElement('div');
  inputEl.id = 'world-input';
  const app = document.getElementById('app') || document.body;
  // After the webgl-stage canvas (first child) so it layers above it; CSS owns the rest (style.css).
  app.insertBefore(inputEl, app.children[1] || null);
  return inputEl;
}

// ── selection (S.worldSelection is the HUD's reactive source; _map.selected feeds the scene) ─────────
export function selectWorld(item) {
  S.worldSelection = item || null;
  _map.selected = item || null;
  // Selection-path preview disabled: only the ship's actual route (serverPath) is drawn. We no longer
  // fetch /ships/{id}/path/{node} on select, so _map.path stays empty and buildPath draws nothing.
  _map.path = [];
  if (item && !item.__shipKind) {
    // Local-graph planets carry no owner/level/ball_color, so fetch full detail for the HUD panel on select.
    if (item.id != null && item.node_id !== undefined && item.owner === undefined) {
      api('GET', `/planets/${item.id}`)
        .then((full) => { if (_map.selected === item) { S.worldSelection = full; _map.selected = full; } })
        .catch(() => {});
    }
  }
  if (scene) scene.redrawPath();   // selection ring + clear any path — never rebuilds the static graph geometry
}

const selectShip = (ship, kind) =>
  ship ? selectWorld({ __shipKind: kind, ship, node_id: ship.current_node_id ?? null }) : selectWorld(null);

// In-map dive globe appearance: built from the LOCAL appearance snapshot (_map.appearance, by node id),
// never fetched per planet — fetching detail per visible planet flooded the server with hundreds of
// GET /planets/{id} when zoomed in. Planets with no snapshot entry render barren (defaults). Cached per
// planet id so it's a stable object (no per-frame allocation); busted on SSE/terraform.
const _diveParamsCache = new Map();   // planet id -> viewer params object
function diveParams(planet) {
  if (!planet || planet.id == null) return null;
  const cached = _diveParamsCache.get(planet.id);
  if (cached) return cached;
  const a = (_map.appearance && _map.appearance[planet.node_id]) || null;
  const params = {
    planetId: planet.id,
    atmosphere: a ? a.atmosphere : 0, temperature: a ? a.temperature : 0,
    grass: a ? a.grass : 0, plants: a ? a.plants : 0, trees: a ? a.trees : 0,
    hue: a ? (a.hue ?? null) : null,
  };
  _diveParamsCache.set(planet.id, params);
  return params;
}
// Refresh one planet's in-map globe after a change (terraform / bio / SSE) without a reload — overwrite
// the cached viewer params. Pass { planetId, atmosphere, temperature, grass, plants, trees, hue }.
export function updateDivePlanet(params) {
  const id = params && params.planetId;
  if (id == null) return;
  _diveParamsCache.set(id, { ...params });
}
// Drop cached dive params so globes re-skin from the (updated) appearance snapshot — used when an SSE
// appearance delta lands for a planet whose id we may not have on hand.
export function clearDiveCache() { _diveParamsCache.clear(); }

// ── live map-state sync (session-scoped, NOT view-scoped) ─────────────────────
// Ownership, sanctuary and appearance are live game state that rides OUTSIDE the cached static graph and
// is drawn by this persistent engine — so it must be kept fresh for the whole session, NOT only while the
// map HUD (Map.svelte) is mounted. Subscribing here (once, from ensureEngine) means a conquest/terraform
// that happens while the player is on another screen is applied immediately to `_map` instead of being
// lost until a reload. The HUD keeps only its own view-scoped reactions (selection panel, chat, sensors).
let _mapSyncWired = false;
let _galaxyReloadTimer = null;
function _wireMapStateSync() {
  if (_mapSyncWired) return;
  _mapSyncWired = true;
  onSSEEvent('planet', (data) => {
    if (!data || data.node_id === undefined) return;   // balls-only deltas carry no node_id — ignore here
    applyOwnership(data.node_id, data.owner_id ?? null);
    if (data.is_sanctuary !== undefined) applySanctuary(data.node_id, data.is_sanctuary);
    if (data.atmosphere !== undefined) { applyAppearance(data.node_id, data); clearDiveCache(); }
  });
  onSSEEvent('galaxy_updated', () => {
    if (_galaxyReloadTimer) return;   // debounce bursts (a multi-planet tick can fire several)
    _galaxyReloadTimer = setTimeout(() => {
      _galaxyReloadTimer = null;
      onGalaxyUpdated().then(clearDiveCache).catch(() => {});   // bust dive cache so re-skinned globes refresh
    }, GALAXY_RELOAD_DEBOUNCE_MS);
  });
}

// ── selection picker (overlapping hits → a "SELECT TARGET" menu, as the old map did) ─────────────────
// Build the picker rows. Each target carries a stable key (de-dupe), a label/meta/icon for the HUD, and
// what to select. Mirrors the old app-map.js mapTargetLabel/mapTargetMeta.
function _shipTarget(h) {
  const own = h.kind === 'own';
  const ship = h.ship;
  const identified = !own && ship.tier === 'intel' && ship.name;
  return {
    key: `ship:${h.kind}:${ship.id ?? ship.name ?? 'own'}`,
    kind: 'ship', icon: 'ship', shipKind: h.kind, ship,
    label: own ? (ship.name || 'Your ship') : (identified ? ship.name : 'Unidentified contact'),
    meta: own ? 'YOUR SHIP' : (ship.tier === 'intel' && ship.owner_id != null ? 'SHIP' : 'CONTACT'),
  };
}
function _worldTarget(ni) {
  const ref = ni.ref;
  const isPlanet = ni.kind === 'planet';
  let meta;
  if (isPlanet) meta = ref.owner_id === S.player?.id ? 'YOUR PLANET' : (ref.owner_id ? 'PLANET' : 'UNCLAIMED');
  else meta = String(ref.type || 'NODE').toUpperCase();
  return {
    key: `world:${ref.node_id ?? ref.id}`,
    kind: 'world', icon: 'planet', node: ref,
    label: isPlanet ? (ref.name || 'Unclaimed planet') : (ref.name || 'Space node'),
    meta,
  };
}
function _uniqTargets(targets) {
  const seen = new Set(); const out = [];
  for (const t of targets) { if (!t || seen.has(t.key)) continue; seen.add(t.key); out.push(t); }
  return out;
}
function _applyTarget(t) {
  if (!t) { selectWorld(null); return; }
  if (t.kind === 'ship') selectShip(t.ship, t.shipKind);
  else selectWorld(t.node);
}
function _openPicker(sx, sy, targets) {
  const items = _uniqTargets(targets);
  if (items.length === 0) { selectWorld(null); scene.redraw(); return; }
  if (items.length === 1) { _applyTarget(items[0]); scene.redraw(); return; }   // nothing ambiguous after de-dupe
  S.mapPicker = { x: sx, y: sy, targets: items };   // the HUD (Map.svelte) renders the menu
}
// Chosen from the HUD picker (Map.svelte): finalize the selection and close the menu.
export function selectPickerTarget(t) { S.mapPicker = null; _applyTarget(t); if (scene) scene.redraw(); }
export function closeMapPicker() { S.mapPicker = null; }

// ── scene callbacks (pick / dive) ────────────────────────────────────────────
function handlePick(sx, sy) {
  if (!scene) return;
  S.mapPicker = null;   // a fresh tap dismisses any open picker before re-resolving
  const r = mapPickRadii();
  // When zoomed in the planet is drawn as a globe far larger than the dot — let the pick radius grow with it.
  const planetPickR = Math.max(r.planetPick, scene.diveGlobeRadiusPx ? scene.diveGlobeRadiusPx() : 0);

  const shipHits = scene.getShipHits()
    .map((h) => ({ h, d: Math.hypot(h.x - sx, h.y - sy) }))
    .filter((o) => o.d <= r.shipPick)
    .sort((a, b) => a.d - b.d);
  const nodeHits = [];
  for (const ni of scene.nodeIndex) {
    if (!ni) continue;
    const p = scene.projectWorld(ni.x, ni.y);
    const d = Math.hypot(p.x - sx, p.y - sy);
    if (d <= planetPickR) nodeHits.push({ ni, d, direct: d <= r.planetDirect });
  }
  nodeHits.sort((a, b) => a.d - b.d);
  const clusterHits = scene.getClusterHits()
    .map((c) => ({ c, d: Math.hypot(c.x - sx, c.y - sy) }))
    .filter((o) => o.d <= Math.max(r.clusterPick, o.c.r || 0))
    .sort((a, b) => a.d - b.d);

  // A cluster under the tap → always offer the menu (its planet + every clustered ship + nearby ships).
  if (clusterHits.length) {
    const cluster = clusterHits[0].c;
    const node = scene.nodeIndex.find((n) => n && n.id === cluster.node_id);
    _openPicker(sx, sy, [
      ...(node ? [_worldTarget(node)] : []),
      ...(cluster.ships || []).map((ship) => _shipTarget({ ship, kind: 'visible' })),
      ...shipHits.map((o) => _shipTarget(o.h)),
    ]);
    return;
  }

  const directNodes = nodeHits.filter((o) => o.direct);
  const directShips = shipHits.filter((o) => o.d <= r.shipDirect);

  // One unambiguous hit → select it straight away (no menu).
  if (directNodes.length === 1 && directShips.length === 0) { selectWorld(directNodes[0].ni.ref); scene.redraw(); return; }
  if (directShips.length === 1 && directNodes.length === 0) { selectShip(directShips[0].h.ship, directShips[0].h.kind); scene.redraw(); return; }

  // Overlapping/ambiguous hits → open the picker.
  const ambiguous = directNodes.length > 1 || directShips.length > 1
    || (directNodes.length && directShips.length)
    || (nodeHits.length && shipHits.length)
    || shipHits.length > 1;
  if (ambiguous) {
    _openPicker(sx, sy, [...nodeHits.map((o) => _worldTarget(o.ni)), ...shipHits.map((o) => _shipTarget(o.h))]);
    return;
  }

  if (nodeHits.length) { selectWorld(nodeHits[0].ni.ref); scene.redraw(); return; }
  if (shipHits.length) { selectShip(shipHits[0].h.ship, shipHits[0].h.kind); scene.redraw(); return; }
  selectWorld(null);
  scene.redraw();
}

// Desktop right-click → "move here": send the ship to the node/planet under the cursor. Picks the nearest
// node only (ships/clusters ignored); the server validates the move (no-op if already there).
function handleRightPick(sx, sy) {
  if (!scene || !S.ship) return;
  const r = mapPickRadii();
  const planetPickR = Math.max(r.planetPick, scene.diveGlobeRadiusPx ? scene.diveGlobeRadiusPx() : 0);
  let node = null, nd = planetPickR ** 2;
  for (const ni of scene.nodeIndex) { if (!ni) continue; const p = scene.projectWorld(ni.x, ni.y); const d = (p.x - sx) ** 2 + (p.y - sy) ** 2; if (d < nd) { nd = d; node = ni; } }
  if (node && node.ref) moveShipTo(node.ref);
}

// Double-tap on (or near) the currently selected planet animates an eased zoom into it, up to the
// dive scale — so a double-tap "enters" the planet, GMaps-style. Returns true to suppress the
// controller's default double-tap zoom-in step. Anywhere else, double-tap just zooms in.
function handleDoubleTap(sx, sy) {
  if (!scene) return false;
  const sel = _map.selected;
  if (!sel || sel.__shipKind) return false;
  const nodeId = sel.node_id ?? sel.id;
  const ni = scene.nodeIndex.find((n) => n && n.id === nodeId);
  if (!ni) return false;
  const p = scene.projectWorld(ni.x, ni.y);
  const r = Math.max(mapPickRadii().planetPick * 1.6, scene.diveGlobeRadiusPx ? scene.diveGlobeRadiusPx() : 0);
  if ((p.x - sx) ** 2 + (p.y - sy) ** 2 > r * r) return false;
  scene.diveToSelected();
  return true;
}

// Dive hook — Phase A just records intent; Phase B turns this into the camera dive into the planet.
let _onDive = null;
export function setDiveHandler(fn) { _onDive = fn; }
function handleDive(planet, progress) { if (_onDive) _onDive(planet, progress); }

// ── state adapter the scene reads each frame ─────────────────────────────────
function getState() {
  return {
    planets: S.planets, otherNodes: S.otherNodes, edges: S.edges,
    nodeCoords: _map.nodeCoords, bounds: _map.bounds, ownerMap: _map.nodeOwnerMap,
    selected: _map.selected, path: _map.path, ship: S.ship, visibleShips: S.mapVisibleShips,
  };
}

// ── lifecycle ────────────────────────────────────────────────────────────────
export function ensureEngine() {
  if (scene) return Promise.resolve(scene);
  if (_starting) return _starting;
  _starting = (async () => {
    // Load the full galaxy graph (IndexedDB-cached + live ownership) and the ship. After this the whole
    // galaxy is resident locally — pan/zoom never refetch.
    try { await Promise.all([reloadMapData(), loadShip()]); } catch (e) { console.warn('engine data load:', e); }
    // Keep `_map` live for the whole session (conquests/terraforms apply even off the map), now that the
    // initial snapshot is loaded. Idempotent — registers exactly once.
    _wireMapStateSync();
    // galaxy-scene.js is part of the loose three.js stage cluster (webapp/stage/), kept external by
    // vite.config and served loose. Resolve it at RUNTIME relative to the served bundle
    // (/svelte-dist/ballgame-svelte.js) → /stage/galaxy-scene.js. The runtime specifier + @vite-ignore
    // stops Rollup from rewriting the path to a wrong /svelte-dist/ URL.
    const sceneModule = '../stage/galaxy-scene.js';
    const { createGalaxyScene } = await import(/* @vite-ignore */ sceneModule);
    const el = _ensureInputLayer();
    scene = createGalaxyScene({
      inputEl: el,
      getRect: () => ({ left: 0, top: 0, width: window.innerWidth, height: window.innerHeight }),
      viewInset: () => _hudInset,
      diveParams,
      getState,
      // Sub-second server time for SMOOTH ship interpolation: serverNowEpoch is floored to whole seconds,
      // which made the travel `frac` (and the ships) jump once per second. Game logic still uses the integer one.
      playerColor, gaiaColor: GAIA_COLOR, now: () => (Date.now() + S.serverClockOffsetMs) / 1000,
      ownColor: () => (S.player ? playerColor(S.player.id) : cssVar('--accent')),
      routeColor: () => (S.player ? playerColor(S.player.id) : cssVar('--accent')),
      clusterMin: MAP_SHIP_CLUSTER_MIN, palette: { accent: cssVar('--accent') },
      jumpChargeSecs: () => Number(GAME.JUMP_CHARGE_SECS) || 60,
      onPick: handlePick, onRightPick: handleRightPick, onDive: handleDive, onDoubleTap: handleDoubleTap,
    });
    scene.redraw();
    const saved = S.mapCamera3;
    if (saved) scene.setCamera(saved);
    else {
      scene.fit();
      // Default framing: zoom to the player's ship.
      const sn = S.ship && _map.nodeCoords[S.ship.current_node_id];
      if (sn) scene.setView(sn.x, sn.y, 300);
    }
    scene.setInteractive(true);
    window.addEventListener('resize', _onResize);
    _syncLoop();
    return scene;
  })();
  return _starting;
}

const _onResize = () => { if (scene) scene.resize(); };

// Run the galaxy loop only when it has something to do: a live galaxy (map/overview, not paused). On the
// planet globe (its own loop), on non-spatial screens, and at login the rAF is fully stopped — no idle
// spin, no GPU work, better battery. Re-synced on every mode/route change.
function _stopLoop() { if (raf) { cancelAnimationFrame(raf); raf = null; } }
function _syncLoop() { if (scene && _mode === 'overview' && !_paused) _startLoop(); else _stopLoop(); }

// Ambient (need===1) render cadence: ship orbit / globe spin are slow, so ~30fps is imperceptible and
// halves their per-frame cost vs full rAF.
const AMBIENT_RENDER_DT = 1 / 30;

function _startLoop() {
  if (raf) return;
  let last = performance.now(), lastPathRef = _map.path, sinceRender = 0;
  const frame = () => {
    if (!scene) { raf = null; return; }
    // Wrap the ENTIRE frame body in try/finally and re-arm the rAF in the finally: a throw ANYWHERE in
    // here (render, a frame callback, refreshVisibleShips, the ship-arrival check) must never break the
    // rAF chain. A broken chain left the galaxy permanently frozen on a black screen with no recovery
    // until a page reload — the inner try only covered the render block, so a throw in the tail killed it.
    try {
      const now = performance.now(); const dt = (now - last) / 1000; last = now;
      // Draw the galaxy only in overview mode. While a planet is dived (mode 'planet'), the planet view —
      // a separate webgl-stage view with its own loop — owns the canvas; drawing the galaxy too would make
      // the two fight over the shared context.
      if (_mode === 'overview' && !_paused) {
        try {
          if (_map.dirty) { _map.dirty = false; scene.redraw(); }
          if (_map.colorDirty) { _map.colorDirty = false; scene.recolor(); }   // ownership recolour (cheap, in-place)
          if (_map.path !== lastPathRef) { lastPathRef = _map.path; scene.redrawPath(); }
          // P1 render governor: tick every rAF (cheap; advances camera + reports what's animating); render
          // every rAF at full-rate (panning etc.), ~30fps when only ambient (orbit/spin), and not at all
          // when idle. sinceRender (time since the last draw) is the dt passed to render and gates ambient.
          const need = scene.tick(dt);
          sinceRender += dt;
          let doRender = false;
          if (need >= 2) doRender = true;                                  // full-rate: every rAF (uncapped)
          else if (need === 1) doRender = sinceRender >= AMBIENT_RENDER_DT; // ambient ~30fps
          if (doRender) { scene.render(sinceRender); sinceRender = 0; }
        } catch (e) {
          if (!_loopErrLogged) { _loopErrLogged = true; console.error('galaxy render frame error:', e); }
        }
      }
      for (const cb of _frameCbs) { try { cb(dt); } catch (e) { console.warn('engine frame cb:', e); } }
      if (Date.now() - (_map.visibleShipsFetchedAt || 0) >= MAP_VISIBLE_SHIPS_INTERVAL_MS) refreshVisibleShips();
      if (S.ship && S.ship.arrival_epoch_seconds > 0 && !S.ship.paused_epoch_seconds &&
          (travelAnimComplete(S.ship) || serverNowEpoch() >= S.ship.arrival_epoch_seconds) && !_map.shipArrivalRefreshing) {
        _map.shipArrivalRefreshing = true; const prev = S.ship;
        refreshShipHop(prev).finally(() => { _map.shipArrivalRefreshing = false; });
      }
    } catch (e) {
      if (!_loopErrLogged) { _loopErrLogged = true; console.error('galaxy loop frame error:', e); }
    } finally {
      raf = requestAnimationFrame(frame);   // ALWAYS re-arm — no exception may kill the loop
    }
  };
  raf = requestAnimationFrame(frame);
}

// Persist the camera (call on logout / before teardown). The world otherwise stays alive for the app's
// lifetime — that's the whole point of the persistent engine.
export function saveCamera() { if (scene) S.mapCamera3 = scene.getCamera(); }

// ── planet dive (the world's "planet" mode) ──────────────────────────────────
// Entering a planet pauses the galaxy and shows the 3D globe (planet-viewer.js, a webgl-stage view).
// Phase B keeps the globe in the planet HUD's slot rect; the full-canvas dive + camera fly is later
// polish. surface() returns to the galaxy overview. planet-viewer.js exposes its window API and is
// loaded as a loose module by index.html.
export function dive(slotEl, params) {
  _mode = 'planet';
  _syncLoop();   // hand the canvas to the planet view (stop the galaxy loop)
  if (slotEl && window.initPlanetViewer) window.initPlanetViewer(slotEl, params);
}
export function updatePlanet(params) { if (window.updatePlanetViewer) window.updatePlanetViewer(params); }
export function surface() {
  _mode = 'overview';
  if (window.pausePlanetViewer) window.pausePlanetViewer();
  _syncLoop();
  if (scene) scene.redraw();
}
export function worldMode() { return _mode; }

// ── HUD-facing API ───────────────────────────────────────────────────────────
export function onFrame(cb) { _frameCbs.add(cb); return () => _frameCbs.delete(cb); }
// HUD reports how many bottom px its panel covers, so recenter/select framing lands the target in the
// visible area above the panel (galaxy-scene's setView shifts the camera by this inset).
export function setHudInset(px) { _hudInset = px || 0; }
export function projectWorld(x, y) { return scene ? scene.projectWorld(x, y) : { x: 0, y: 0 }; }
export function setView(x, y, z, animate) { if (scene) scene.setView(x, y, z, animate ? { animate: true } : undefined); }
// Centre a world point in the visible area (above the HUD panel) at the CURRENT zoom — just a pan, no
// zoom change, so there's no dramatic zoom-out/in. Used when a planet is selected.
export function centerWorld(x, y, animate) { if (scene) scene.setView(x, y, scene.getScale(), animate ? { animate: true } : undefined); }
export function redraw() { if (scene) scene.redraw(); }
export function setInteractive(on) { if (scene) scene.setInteractive(on); }
export function hasScene() { return !!scene; }
