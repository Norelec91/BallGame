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
  const worldClear = route === 'map' || route === 'planet';   // canvas revealed (galaxy on map, globe on planet)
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
  if (item && !item.__shipKind) {
    const nodeId = item.node_id !== undefined ? item.node_id : item.id;
    _map.path = [];
    _map.pathRequestFor = nodeId;
    if (S.ship?.current_node_id && nodeId !== S.ship.current_node_id) {
      api('GET', `/ships/${S.ship.id}/path/${nodeId}`)
        .then((r) => { if (_map.pathRequestFor === nodeId) { _map.path = r.path || []; if (scene) scene.redrawPath(); } })
        .catch(() => {});
    }
    // Local-graph planets carry no owner/level/ball_color, so fetch full detail for the HUD panel on select.
    if (item.id != null && item.node_id !== undefined && item.owner === undefined) {
      api('GET', `/planets/${item.id}`)
        .then((full) => { if (_map.selected === item) { S.worldSelection = full; _map.selected = full; } })
        .catch(() => {});
    }
  } else {
    _map.path = [];
  }
  if (scene) scene.redrawPath();   // selection ring + route only — never rebuilds the static graph geometry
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
    // Load the full galaxy graph (IndexedDB-cached + live ownership) and the ship. After this the whole
    // galaxy is resident locally — pan/zoom never refetch.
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

// Ambient (need===1) render cadence: ship orbit / globe spin are slow, so ~30fps is imperceptible and
// halves their per-frame cost vs full rAF. Full-rate (need===2) still renders every frame.
const AMBIENT_RENDER_DT = 1 / 30;

function _startLoop() {
  if (raf) return;
  let last = performance.now(), lastPathRef = _map.path, sinceRender = 0, ambientAccum = 0;
  const frame = () => {
    if (!scene) { raf = null; return; }
    const now = performance.now(); const dt = (now - last) / 1000; last = now;
    // Draw the galaxy only in overview mode. While a planet is dived (mode 'planet'), the planet view —
    // a separate webgl-stage view with its own loop — owns the canvas; drawing the galaxy too would make
    // the two fight over the shared context.
    if (_mode === 'overview' && !_paused) {
      // Guard the whole render block: a single throwing frame must NOT break the rAF chain (that left the
      // galaxy frozen until a page reload). On error we log once and keep looping — the next good frame
      // recovers, and the message points at the root cause.
      try {
        if (_map.dirty) { _map.dirty = false; scene.redraw(); }
        if (_map.colorDirty) { _map.colorDirty = false; scene.recolor(); }   // ownership recolour (cheap, in-place)
        if (_map.path !== lastPathRef) { lastPathRef = _map.path; scene.redrawPath(); }
        scene.setInteractive(onboardingIsComplete());
        // P1 render governor: tick every rAF (cheap; advances camera + reports what's animating); render
        // every frame at full-rate, ~30fps when only ambient (orbit/spin), and not at all when idle.
        const need = scene.tick(dt);
        sinceRender += dt;
        let doRender = need >= 2;
        if (!doRender && need === 1) { ambientAccum += dt; if (ambientAccum >= AMBIENT_RENDER_DT) doRender = true; }
        if (doRender) { scene.render(sinceRender); sinceRender = 0; ambientAccum = 0; }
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
