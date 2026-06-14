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
  travelAnimComplete, refreshShipHop, onboardingIsComplete, loadShip,
} from './app-core.js';
import {
  _map, reloadMapData, refreshVisibleShips, mapPickRadii, planetForNode, mapOnboardingNodeId,
  GAIA_COLOR, MAP_SHIP_CLUSTER_MIN, MAP_VISIBLE_SHIPS_INTERVAL_MS,
} from './map-logic.js';
import { storeOf } from './app-state.js';

const cssVar = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

let scene = null;
let inputEl = null;
let raf = null;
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
  const worldClear = route === 'map' || route === 'planet';
  _paused = !worldClear;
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
  if (worldClear && scene) scene.redraw();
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
  _map.dirty = true;
  if (item && !item.__shipKind) {
    const nodeId = item.node_id !== undefined ? item.node_id : item.id;
    _map.path = [];
    _map.pathRequestFor = nodeId;
    if (S.ship?.current_node_id && nodeId !== S.ship.current_node_id) {
      api('GET', `/ships/${S.ship.id}/path/${nodeId}`)
        .then((r) => { if (_map.pathRequestFor === nodeId) { _map.path = r.path || []; _map.dirty = true; } })
        .catch(() => {});
    }
  } else {
    _map.path = [];
  }
  if (scene) scene.redraw();
}

const selectShip = (ship, kind) =>
  ship ? selectWorld({ __shipKind: kind, ship, node_id: ship.current_node_id ?? null }) : selectWorld(null);

// In-map dive globe: the map planet object lacks the appearance fields the 3D globe needs, so prefetch
// + cache the planet detail on selection and expose it as viewer params the scene reads each frame
// while diving (galaxy-scene.updateDiveGlobe → preparePlanet/renderPlanetAt).
const _planetDetail = new Map();   // planet id -> detail (null = fetch in flight)
const _diveParamsCache = new Map();   // planet id -> viewer params object (built once, reused per frame)
function prefetchPlanetDetail(id) {
  if (id == null || _planetDetail.has(id)) return;
  _planetDetail.set(id, null);
  api('GET', `/planets/${id}`).then((d) => _planetDetail.set(id, d)).catch(() => _planetDetail.delete(id));
}
function diveParams(planet) {
  if (!planet || planet.id == null) return null;
  prefetchPlanetDetail(planet.id);
  const cached = _diveParamsCache.get(planet.id);
  if (cached) return cached;                      // stable object → no per-frame allocation
  const d = _planetDetail.get(planet.id);
  if (!d) return null;
  const params = { planetId: d.id, atmosphere: d.atmosphere, temperature: d.temperature,
    grass: d.grass || 0, plants: d.plants || 0, trees: d.trees || 0,
    hue: d.hue ?? null };
  _diveParamsCache.set(planet.id, params);
  return params;
}
// Refresh the in-map dive caches for one planet so its globe re-skins after a change (terraform / bio /
// SSE update) without a page reload. Pass the viewer params ({ planetId, atmosphere, temperature, grass,
// plants, trees, hue }); they overwrite both the cached params and the cached detail.
export function updateDivePlanet(params) {
  const id = params && params.planetId;
  if (id == null) return;
  _diveParamsCache.set(id, { ...params });
  _planetDetail.set(id, { id, ...params });
}

// ── scene callbacks (pick / dive) ────────────────────────────────────────────
function handlePick(sx, sy) {
  if (!scene) return;
  // While onboarding is incomplete the map is in guided mode: the camera is locked (taps still pass
  // through, see controls) and only the current target planet is selectable — taps elsewhere are
  // ignored so the flow stays on rails.
  if (!onboardingIsComplete()) {
    const onbId = mapOnboardingNodeId();
    if (onbId == null) return;
    const ni = scene.nodeIndex.find((n) => n && n.id === onbId);
    if (!ni) return;
    const p = scene.projectWorld(ni.x, ni.y);
    const rr = Math.max(mapPickRadii().planetPick, scene.diveGlobeRadiusPx ? scene.diveGlobeRadiusPx() : 0);
    if ((p.x - sx) ** 2 + (p.y - sy) ** 2 <= rr * rr) { selectWorld(ni.ref); scene.redraw(); }
    return;
  }
  const r = mapPickRadii();
  // When zoomed in the planet is drawn as a globe far larger than the dot — let the pick radius grow with it.
  const planetPickR = Math.max(r.planetPick, scene.diveGlobeRadiusPx ? scene.diveGlobeRadiusPx() : 0);
  let ship = null, sd = r.shipPick ** 2;
  for (const h of scene.getShipHits()) { const d = (h.x - sx) ** 2 + (h.y - sy) ** 2; if (d < sd) { sd = d; ship = h; } }
  let node = null, nd = planetPickR ** 2;
  for (const ni of scene.nodeIndex) { if (!ni) continue; const p = scene.projectWorld(ni.x, ni.y); const d = (p.x - sx) ** 2 + (p.y - sy) ** 2; if (d < nd) { nd = d; node = ni; } }
  let cluster = null, cd = r.clusterPick ** 2;
  for (const c of scene.getClusterHits()) { const d = (c.x - sx) ** 2 + (c.y - sy) ** 2; if (d < cd) { cd = d; cluster = c; } }
  if (cluster && !node && !ship) selectWorld(planetForNode(cluster.node_id));
  else if (ship && (!node || sd <= nd)) selectShip(ship.ship, ship.kind);
  else if (node) selectWorld(node.ref);
  else selectWorld(null);
  scene.redraw();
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
    try { await Promise.all([reloadMapData(), loadShip()]); } catch (e) { console.warn('engine data load:', e); }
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
      // The pulsing 3D onboarding marker (galaxy-scene overlay) tracks this node while a guided map
      // beat is active; null hides it. Tap is handled by handlePick (gated above to this node).
      onboardingTarget: () => (onboardingIsComplete() ? null : mapOnboardingNodeId()),
      onPick: handlePick, onDive: handleDive, onDoubleTap: handleDoubleTap,
    });
    scene.redraw();
    const saved = onboardingIsComplete() ? S.mapCamera3 : null;
    if (saved) scene.setCamera(saved);
    else {
      scene.fit();
      // During onboarding the camera is locked (only the target is tappable), so keep the fit() framing —
      // which, with the restricted onboarding map, shows the capital AND the tutorial colony — instead of
      // zooming into the ship, or the colony would sit off-screen and unreachable. Post-onboarding, zoom
      // to the ship as the default framing.
      if (onboardingIsComplete()) {
        const sn = S.ship && _map.nodeCoords[S.ship.current_node_id];
        if (sn) scene.setView(sn.x, sn.y, 8);
      }
    }
    scene.setInteractive(onboardingIsComplete());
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

function _startLoop() {
  if (raf) return;
  let last = performance.now(), lastPathRef = _map.path;
  const frame = () => {
    if (!scene) { raf = null; return; }
    const now = performance.now(); const dt = (now - last) / 1000; last = now;
    // Draw the galaxy only in overview mode. While a planet is dived (mode 'planet'), the planet view —
    // a separate webgl-stage view with its own loop — owns the canvas; drawing the galaxy too would make
    // the two fight over the shared context.
    if (_mode === 'overview' && !_paused) {
      if (_map.dirty) { _map.dirty = false; scene.redraw(); }
      if (_map.path !== lastPathRef) { lastPathRef = _map.path; scene.redraw(); }
      scene.setInteractive(onboardingIsComplete());
      scene.frame(dt);
    }
    for (const cb of _frameCbs) { try { cb(dt); } catch (e) { console.warn('engine frame cb:', e); } }
    if (Date.now() - (_map.visibleShipsFetchedAt || 0) >= MAP_VISIBLE_SHIPS_INTERVAL_MS) refreshVisibleShips();
    if (S.ship && S.ship.arrival_epoch_seconds > 0 && !S.ship.paused_epoch_seconds &&
        (travelAnimComplete(S.ship) || serverNowEpoch() >= S.ship.arrival_epoch_seconds) && !_map.shipArrivalRefreshing) {
      _map.shipArrivalRefreshing = true; const prev = S.ship;
      refreshShipHop(prev).finally(() => { _map.shipArrivalRefreshing = false; });
    }
    raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);
}

// Persist the camera (call on logout / before teardown). The world otherwise stays alive for the app's
// lifetime — that's the whole point of the persistent engine.
export function saveCamera() { if (onboardingIsComplete() && scene) S.mapCamera3 = scene.getCamera(); }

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
