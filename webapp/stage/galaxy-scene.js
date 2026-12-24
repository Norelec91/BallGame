'use strict';

/* Three.js galaxy scene — the imperative rendering island that replaces the Leaflet map.
 *
 * Step 2a builds the STATIC graph (edges, planets, other nodes, selection, shortest path) on an
 * orthographic camera with the custom pan/zoom/inertia controller. Ships (Step 2b) and HTML-overlay
 * labels (Step 3) layer on top of the same scene/camera.
 *
 * Shape: `createGalaxyScene(canvas, deps)` returns a handle with `redraw()`, `frame(dt)`, `fit()`,
 * `setCamera/getCamera`, `screenToWorld/projectWorld`, `getScale()` and `destroy()`. It owns the
 * renderer/scene/camera/controls; the host (Map.svelte) feeds data and receives picks via deps —
 * no app imports here, so it stays a portable, framework-agnostic island.
 *
 * deps = {
 *   getState():   { planets, otherNodes, edges, nodeCoords, bounds, ownerMap, selected, path, waypoints }
 *   playerColor(ownerId) -> '#rrggbb'
 *   gaiaColor:    '#ffffff'      // neutral / unclaimed
 *   onPick(cssX, cssY)           // a tap that wasn't a drag (host hit-tests via projectWorld)
 *   onCameraChange()             // optional: fired on pan/zoom (host can persist the camera)
 * }
 */

import * as THREE from 'three';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { createGalaxyControls } from './galaxy-controls.js';
import { layoutLabels, clusterMinForScale, opacityToward, rampUp } from './map-declutter.js';
import { renderPlanetParamsAt, ensurePlanetField } from './planet-viewer.js';
import { buildHullGeometry, buildBandsGeometry } from './ship-viewer.js';
import { getRenderer, getCanvas, stageSize, setViewportRect, clearStage, onContextRestore, getContextStats } from './webgl-stage.js';

// Scale tiers for zoom-gating. getScale() returns zoom / fitZoom, where "1.0 == whole-galaxy fit",
// so these thresholds are independent of pixel size.
const NODE_PX = 7;               // dot diameter in CSS px — uniform, soft-edged (the spike's look)
const EDGE_FAINT = 0.08;         // unowned / cross-owner edges (faint base)
const EDGE_OWNED = 0.45;         // both endpoints same owner — owner-coloured "territory" arcs
const ORBIT_RADIUS_PX = 11;      // ship orbit offset from a node centre (px)
const ORBIT_LINEAR_PXPS = 20;    // target on-screen orbit speed (px/s): angular speed = this / orbit-radius-px,
                                 // so ships orbit slowly when zoomed in (big orbit) and quickly when zoomed out.
const SHIP_HIT_PX = 22;          // tap radius for ship markers (px)
const NAME_SCALE = 6;            // show ALL names at/after this scale (old MAP_NAME_MIN_SCALE)
const OWNED_SCALE = 1.3;         // show owned/capital/ship-here planet names at/after this scale
const LABEL_FLOOR_SCALE = 0.97;  // below this no node label can ramp in (OWNED_SCALE's fade start) → skip the pass
const MAX_NODE_LABELS = 100;     // cap candidates fed to the O(n²) declutter (only ~dozens ever show) — a
                                 // dense viewport can hold thousands of owned planets, which stuttered the pan
const DIVE_START = 6;            // scale where the dot starts cross-fading into the 3D globe (lower = globes
                                 // appear at a wider/smaller zoom). Tunable.
const DIVE_FULL = 52;            // scale where the globe is fully grown (wide band = gradual, no jump)
const MIN_OUT_SCALE = 0.7;       // furthest zoom-out: camera.zoom floor = fitZoom * this (1.0 == fit)
const DIVE_MAX_FRAC = 0.25;      // globe's max on-map size as a fraction of min(viewport W,H)
const MIN_GLOBE_SPACING = 16;    // node-spacing threshold (WORLD units) the globe diameter is capped to (× zoom):
                                 // two nodes ≥ this far apart never overlap. Lower = no-overlap for more (closer)
                                 // pairs but smaller globes; higher = bigger globes but more overlap in dense spots.
const DIVE_WARM = DIVE_START * 0.8;   // pre-fetch + pre-build the globe below this scale (before it shows)
const GRID_CELL = 320;           // world units per spatial-grid cell (P2): buckets nodes for viewport queries
const EDGE_DRAW_MIN_SCALE = 2.5; // below this map scale the (local) edges are hidden — a blur when zoomed out
const MAX_GLOBES = 12;           // max live 3D globes drawn per frame (nearest the viewport centre). Each is a
                                 // full sphere-shader render, so an uncapped dense view tanks drawDiveGlobes;
                                 // the rest keep their flat dots. Tunable.

function createGalaxyScene(deps) {
  const playerColor = deps.playerColor;
  const gaiaColor = deps.gaiaColor || '#ffffff';

  // Shared WebGL stage: one renderer/canvas behind the UI. The galaxy renders into the map area's rect
  // (deps.getRect) via scissor; gestures attach to deps.inputEl (a transparent overlay div over the
  // same rect). No own renderer/canvas — the stage owns the single persistent context.
  const renderer = getRenderer();
  const canvas = getCanvas();
  const inputEl = deps.inputEl || canvas;
  const DPR = renderer.getPixelRatio();   // match the stage's drawing-buffer ratio (dot size + label texture res)
  const _rect = () => (deps.getRect ? deps.getRect() : (() => { const s = stageSize(); return { left: 0, top: 0, width: s.W, height: s.H }; })());

  const scene = new THREE.Scene();
  let W = Math.max(1, _rect().width), H = Math.max(1, _rect().height);
  const camera = new THREE.OrthographicCamera(-W / 2, W / 2, H / 2, -H / 2, -1000, 1000);
  camera.position.z = 10;
  let fitZoom = 1;

  // Soft round dot texture (antialiased disc) — gives the spike's softer dots vs a hard shader cutoff.
  const dotTex = (() => {
    const s = 64, cv = document.createElement('canvas'); cv.width = cv.height = s;
    const g = cv.getContext('2d'); g.beginPath(); g.arc(s / 2, s / 2, s / 2 - 2, 0, Math.PI * 2); g.fillStyle = '#fff'; g.fill();
    const t = new THREE.CanvasTexture(cv); t.needsUpdate = true; return t;
  })();
  // A 4-point star glint (soft core + cross spikes) for the twinkling sanctuary marker.
  const starTex = (() => {
    const s = 64, cx = s / 2, cy = s / 2, cv = document.createElement('canvas'); cv.width = cv.height = s;
    const g = cv.getContext('2d');
    let core = g.createRadialGradient(cx, cy, 0, cx, cy, s * 0.16);
    core.addColorStop(0, 'rgba(255,255,255,1)'); core.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = core; g.beginPath(); g.arc(cx, cy, s * 0.16, 0, Math.PI * 2); g.fill();
    g.globalCompositeOperation = 'lighter';
    let hg = g.createLinearGradient(0, cy, s, cy);
    hg.addColorStop(0, 'rgba(255,255,255,0)'); hg.addColorStop(0.5, 'rgba(255,255,255,0.95)'); hg.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = hg; g.fillRect(0, cy - 1, s, 2);
    let vg = g.createLinearGradient(cx, 0, cx, s);
    vg.addColorStop(0, 'rgba(255,255,255,0)'); vg.addColorStop(0.5, 'rgba(255,255,255,0.95)'); vg.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = vg; g.fillRect(cx - 1, 0, 2, s);
    const t = new THREE.CanvasTexture(cv); t.needsUpdate = true; return t;
  })();

  // Overlay scene: labels (text sprites) and the selection ring render here in a
  // pass AFTER the dive globes (all depthTest:false), so they sit on top of the globes. Being inside the
  // WebGL canvas they also sit behind the opaque DOM HUD panels naturally — no z-index juggling.
  const overlayScene = new THREE.Scene();
  const FADE_RATE = 13;            // opacity easing speed (per second)

  // Text → CanvasTexture cache: drawn once per text+style at DPR (crisp), reused every frame. LRU-capped:
  // a huge galaxy has thousands of distinct names, so without a cap these GPU textures grew unbounded as
  // you panned, eventually exhausting mobile GPU memory → WebGL context loss (black screen + white flashes).
  const _texCache = new Map();
  const _TEX_CACHE_MAX = 600;   // > the most labels ever on screen at once (MAX_NODE_LABELS + ships), so the
                                // LRU only ever evicts off-screen entries (visible ones are touched each frame)
  function roundRectPath(g, x, y, w, h, r) {
    g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r);
    g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
  }
  function textTexture(text, color, weight, fontPx, badge) {
    const key = `${badge ? 'b' : 't'}|${fontPx}|${weight}|${color}|${text}`;
    let e = _texCache.get(key);
    if (e) { _texCache.delete(key); _texCache.set(key, e); return e; }   // LRU touch (re-insert = most recent)
    const font = `${weight === 'bold' ? '700 ' : ''}${fontPx}px Consolas,"Lucida Console",Monaco,monospace`;
    const meas = document.createElement('canvas').getContext('2d');
    meas.font = font;
    const tw = Math.ceil(meas.measureText(text).width);
    const padX = badge ? 6 : 2, padY = badge ? 3 : 2;
    const w = tw + padX * 2, h = Math.ceil(fontPx * 1.3) + padY * 2;
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.ceil(w * DPR)); cv.height = Math.max(1, Math.ceil(h * DPR));
    const g = cv.getContext('2d');
    g.scale(DPR, DPR);
    g.font = font; g.textAlign = 'center'; g.textBaseline = 'middle';
    if (badge) {
      roundRectPath(g, 0.75, 0.75, w - 1.5, h - 1.5, 4);
      g.fillStyle = 'rgba(3,8,10,.92)'; g.fill();
      g.lineWidth = 1; g.strokeStyle = 'rgba(0,180,216,.72)'; g.stroke();
    }
    g.fillStyle = color; g.fillText(text, w / 2, h / 2);
    const tex = new THREE.CanvasTexture(cv);
    tex.minFilter = THREE.LinearFilter; tex.generateMipmaps = false; tex.needsUpdate = true;
    e = { tex, w, h };
    _texCache.set(key, e);
    if (_texCache.size > _TEX_CACHE_MAX) {                 // evict least-recently-used (Map preserves insert order)
      const oldKey = _texCache.keys().next().value;
      const old = _texCache.get(oldKey);
      _texCache.delete(oldKey);
      old.tex.dispose();
    }
    return e;
  }

  // Keyed label sprite pool (key = stable entity id) so each keeps its own eased opacity across frames;
  // the declutter pass (map-declutter.js) decides which survive collisions, the rest fade out.
  const labels = new Map();        // key -> { spr, op }
  function labelSprite(key) {
    let s = labels.get(key);
    if (!s) {
      const spr = new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, depthTest: false, depthWrite: false }));
      spr.renderOrder = 40; spr.visible = false;
      overlayScene.add(spr);
      s = { spr, op: 0 };
      labels.set(key, s);
    }
    return s;
  }

  // ── geometry holders ────────────────────────────────────────────────────────
  let nodePoints = null;           // Points: planets + other nodes
  let _nodeMat = null;             // the Points ShaderMaterial — created ONCE, reused across rebuilds
  let nodeIndex = [];              // parallel to point order: {id, x, y, kind, ownerId, selectable}
  let _nodeGrid = null;            // P2: Map<"cx,cy", number[]> of nodeIndex slots → viewport queries (O(visible))
  let _nodeById = null;            // node id → nodeIndex entry, for O(1) lookups (sel ring / focusSelected)
  let edgesOwned = null, edgesFaint = null;   // two LineSegments (1px GL lines), VIEWPORT-CULLED
  // Edge culling: the geometry only ever holds the edges currently on screen, not all 62k. `_edgesByNode`
  // maps a node id → its incident edge indices; `_allEdges` is the [a,b] pairs. Built once on redraw; the
  // visible subset is rebuilt only when panning into new grid cells (or on recolor), via the node grid.
  let _edgesByNode = null, _allEdges = null, _edgeViewKey = null, _edgesDirty = false;
  let pathLine = null;             // selected ship/route path
  let sanctuaryStar = null;        // twinkling star marker on sanctuary planets (visible from afar)
  let _starMat = null;
  let _sanctCount = 0;
  // Fat-line (Line2) materials render lines as antialiased, joined, width-controllable quads — no 1px
  // GL-line aliasing or joint gaps. Each needs its pixel resolution kept in sync with the map-area size.
  const _lineMaterials = [];
  const RING_LINE_PX = 1.8, PATH_LINE_PX = 2.2, ROUTE_LINE_PX = 2.2, EDGE_LINE_PX = 1.2;
  function registerLineMaterial(m) { m.resolution.set(Math.max(1, W), Math.max(1, H)); _lineMaterials.push(m); return m; }
  // The selection ring is a smooth, constant-width fat-line circle (Line2), not a 1px GL line
  // loop — no aliasing or joint gaps at any size. Scaled per frame to the planet's on-screen radius.
  const selRing = makeFatCircle(0x00b4d8);
  selRing.visible = false; overlayScene.add(selRing);

  function makeRing(color) {
    const g = new THREE.RingGeometry(0.82, 1.0, 32);
    const m = new THREE.MeshBasicMaterial({ color, transparent: true, side: THREE.DoubleSide, depthTest: false });
    const mesh = new THREE.Mesh(g, m);
    mesh.renderOrder = 10;
    return mesh;
  }

  // Unit-circle outline (radius 1) as a closed fat line — scaled per frame to a world radius, keeping a
  // constant pixel width and smooth (antialiased, gap-free) edges at any size.
  function unitCircleGeometry() {
    const N = 64, pts = [];
    for (let i = 0; i <= N; i++) { const a = (i / N) * Math.PI * 2; pts.push(Math.cos(a), Math.sin(a), 0); }
    const g = new LineGeometry(); g.setPositions(pts);
    return g;
  }
  function makeFatCircle(colorHex) {
    const mat = registerLineMaterial(new LineMaterial({ color: new THREE.Color(colorHex), transparent: true, linewidth: RING_LINE_PX, worldUnits: false, depthTest: false }));
    const line = new Line2(unitCircleGeometry(), mat);
    line.frustumCulled = false; line.renderOrder = 32;
    return line;
  }

  // Waypoint rings: a white outline around each of the player's jump waypoints, so they read on the map at
  // a glance. Same size as the selection ring, but white and gently pulsing: its opacity eases between a
  // floor and a peak, never fading out. On the selected node the selection ring replaces it. One Line2 per
  // waypoint in view, all sharing the unit circle and one material (the pulse is global).
  const WAYPOINT_PULSE_SECS = 2.4;         // one full fade down and back up
  const WAYPOINT_OPACITY_MIN = 0.35, WAYPOINT_OPACITY_MAX = 0.85;
  const _wpRingGeo = unitCircleGeometry();
  // Translucent fat-line segments overlap at their joints, and blending there twice beads the ring with
  // brighter dots. A strict depth test lets each pixel blend once: the ring is a flat circle at one depth,
  // so a second fragment on the same pixel fails LessDepth. Rings sit at z=1, above the ships near z=0.
  const _wpRingMat = registerLineMaterial(new LineMaterial({ color: new THREE.Color('#ffffff'), transparent: true, opacity: WAYPOINT_OPACITY_MAX, linewidth: RING_LINE_PX, worldUnits: false, depthTest: true, depthWrite: true, depthFunc: THREE.LessDepth }));
  const _wpRings = [];        // Line2 pool, grown on demand (one per waypoint in view)
  let _wpListRef = null;      // the waypoint list last seen in getState (the node ids are rebuilt when it changes)
  let _wpNodeIds = [];
  let _wpShown = 0;           // rings drawn in the last render: while > 0, tick keeps an ambient render for the pulse

  const col = new THREE.Color();
  const hex2rgb = (hex, out, i) => { col.set(hex); out[i] = col.r; out[i + 1] = col.g; out[i + 2] = col.b; };
  const clamp01 = v => (v < 0 ? 0 : v > 1 ? 1 : v);

  // ── ship layer (native three.js objects) ─────────────────────────────────────
  // A handful of ships redrawn every frame: own ship (orbit when docked, interpolating with a dashed
  // route in transit), foreign ships (orbiting/travelling), and clusters. Markers are one InstancedMesh
  // of unit arrowheads scaled to px/zoom; ship NAME / "×N" text is the HTML label layer (Step 3). Hit
  // regions are rebuilt each frame for the host's tap picking.
  const SHIP_MAX = 1024;
  // LOD exactly like the planets (flat dot ⇄ live 3D globe): from afar a ship is the stylised FLAT
  // arrowhead; as you zoom it CROSS-FADES into the LIT 3D hull (ship-viewer.js) over the SAME zoom band the
  // dive globes use, so ships and planets transition in lockstep. Both are instanced and share the SAME
  // per-instance matrix; during the fade the ship pass writes BOTH (_shipTargets) and blends by opacity.
  const shipFlat = new THREE.InstancedMesh(makeFlatShipGeometry(), new THREE.MeshBasicMaterial({ depthTest: false, side: THREE.DoubleSide, transparent: true }), SHIP_MAX);
  shipFlat.count = 0; shipFlat.frustumCulled = false; shipFlat.renderOrder = 20;
  shipFlat.userData.ownerColored = true;   // the flat far-zoom marker is the per-owner glyph
  // 3D hull: a NEUTRAL gunmetal model (no per-owner tint) — ownership shows only on the wing bands below.
  // Real depth (test+write) so the model self-occludes; the overlay pass clears depth first so ships still
  // sit ON TOP of the graph + dive globes (see frame()).
  const shipMesh = new THREE.InstancedMesh(makeShipGeometry(), new THREE.MeshLambertMaterial({ color: 0x8d99a8, side: THREE.FrontSide, transparent: true }), SHIP_MAX);
  shipMesh.count = 0; shipMesh.frustumCulled = false; shipMesh.renderOrder = 20;
  shipMesh.userData.ownerColored = false;
  // Wing bands: the per-owner accent on the 3D ship (instanced, tinted via instanceColor like the flat marker).
  const shipBands = new THREE.InstancedMesh(makeBandsGeometry(), new THREE.MeshLambertMaterial({ side: THREE.FrontSide, transparent: true }), SHIP_MAX);
  shipBands.count = 0; shipBands.frustumCulled = false; shipBands.renderOrder = 21;
  shipBands.userData.ownerColored = true;
  const _shipTargets = [];   // mesh(es) the ship pass writes this frame (flat / hull+bands / cross-fade)
  let _shipLodOp = 0;        // current LOD fade (0 = flat arrow, 1 = 3D hull) — sizes the selection ring
  // Lighting for the lit 3D hulls (only affects lit materials — the MeshBasic labels/rings/sprites/flat
  // ships in the overlay are unaffected). Key light comes roughly from the camera (+Z) so the decks read.
  overlayScene.add(new THREE.AmbientLight(0xffffff, 1.3));
  const _shipLight = new THREE.DirectionalLight(0xffffff, 1.8); _shipLight.position.set(0.4, 0.5, 1); overlayScene.add(_shipLight);
  // In the overlay pass (rendered AFTER the dive globes), so ships draw ON TOP of the planet globes
  // instead of being painted over by them (the main scene renders before drawDiveGlobes).
  overlayScene.add(shipFlat);
  overlayScene.add(shipMesh);
  overlayScene.add(shipBands);

  const routeLine = new Line2(new LineGeometry(), registerLineMaterial(new LineMaterial({
    color: new THREE.Color('#00b4d8'), transparent: true, opacity: 0.6, linewidth: ROUTE_LINE_PX, worldUnits: false,
    dashed: true, dashSize: 1, gapSize: 1, depthTest: false })));
  // renderOrder 8: above the planet dots (5) and sanctuary stars (6) so the ship route is not hidden by
  // planets, still below the ships (20+) which stay on top.
  routeLine.visible = false; routeLine.frustumCulled = false; routeLine.renderOrder = 8;
  scene.add(routeLine);

  const shipSelRing = makeRing(0x00b4d8); shipSelRing.visible = false; shipSelRing.renderOrder = 21; overlayScene.add(shipSelRing);

  // Jump charge FX: a swirl of soft particles around a ship while it charges a waypoint jump. The ring
  // converges and brightens as the charge nears completion, then vanishes when the ship teleports.
  const JUMP_FX_COUNT = 48;
  const _jumpFxPos = new Float32Array(JUMP_FX_COUNT * 3);
  const _jumpFxSeed = Array.from({ length: JUMP_FX_COUNT }, (_, k) => ({
    a: (k / JUMP_FX_COUNT) * Math.PI * 2 + Math.random() * 0.3,
    rr: 0.45 + Math.random() * 0.55,
    spin: 0.7 + Math.random() * 0.9,
  }));
  const jumpFxGeo = new THREE.BufferGeometry();
  jumpFxGeo.setAttribute('position', new THREE.BufferAttribute(_jumpFxPos, 3));
  const jumpFxMat = new THREE.PointsMaterial({
    size: 9, map: dotTex, transparent: true, depthTest: false, depthWrite: false,
    blending: THREE.AdditiveBlending, sizeAttenuation: false, opacity: 0.9, color: new THREE.Color('#00b4d8'),
  });
  const jumpFx = new THREE.Points(jumpFxGeo, jumpFxMat);
  jumpFx.visible = false; jumpFx.frustumCulled = false; jumpFx.renderOrder = 22; overlayScene.add(jumpFx);

  // The charging ship's drawn marker (NOT the node centre — a docked ship orbits its node, so the FX must
  // follow the marker, otherwise the swirl sits on the planet). Captured during the ship pass below.
  let _jumpFxAnchor = null;   // { x, y, hex, ready } | null

  function updateJumpFx(now) {
    const a = _jumpFxAnchor;
    if (!a) { jumpFx.visible = false; return; }
    // Converge over the charge: full spread at the start, tight toward completion. The charge duration
    // comes from the server config (deps.jumpChargeSecs) so the FX stays in sync if JUMP_CHARGE_SECS changes.
    const chargeSecs = (deps.jumpChargeSecs ? deps.jumpChargeSecs() : 60) || 60;
    const remain = a.ready - now;
    const progress = clamp01(1 - remain / chargeSecs);
    const ringWorld = (30 / camera.zoom) * (1 - 0.75 * progress);
    const t = performance.now() / 1000;
    for (let k = 0; k < JUMP_FX_COUNT; k++) {
      const s = _jumpFxSeed[k];
      const ang = s.a + t * s.spin * (1 + progress);   // swirl faster as it nears completion
      const r = ringWorld * s.rr;
      const j = k * 3;
      _jumpFxPos[j] = a.x + Math.cos(ang) * r;
      _jumpFxPos[j + 1] = a.y + Math.sin(ang) * r;
      _jumpFxPos[j + 2] = 1.5;
    }
    jumpFxGeo.attributes.position.needsUpdate = true;
    jumpFxMat.color.set(a.hex);
    jumpFxMat.size = 7 + 6 * progress;          // grows/intensifies as it charges
    jumpFxMat.opacity = 0.5 + 0.5 * progress;
    jumpFx.visible = true;
  }

  let shipHits = [], clusterHits = [];
  let _orbitPhase = 0, _orbitLastT = 0;   // integrated orbit angle + last sample time (zoom-aware orbit speed)
  let _labelsFading = false;       // P1: any label opacity still easing this frame → keep rendering full-rate
  let _dirtyRender = true;         // P1: a one-off redraw/resize happened → force one render even if idle
  const shipNodeIds = new Set();   // nodes that currently host a ship (for "ship-here" label gating)
  // Spatial grid of visible ships, bucketed by their node's world cell, so the per-frame ship pass visits
  // only the viewport cells instead of scanning every ship on the map. Rebuilt only when the ship LIST
  // changes (its array ref; ~every 4s / on SSE), not per frame — the per-frame scan over the whole fleet
  // was what grew with fleet size and stuttered the pan.
  let _shipGrid = null, _shipGridRef = null;
  const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _sc = new THREE.Vector3();

  function makeFlatShipGeometry() {
    // The stylised flat arrowhead marker (the far-zoom LOD), pointing +x, two triangles in the map plane.
    const v = new Float32Array([1, 0, 0, -0.65, -0.55, 0, -0.35, 0, 0,  1, 0, 0, -0.35, 0, 0, -0.65, 0.55, 0]);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(v, 3));
    return g;
  }

  // Reorient a ship-space geometry for the top-down map: nose +Z → +X (the travel direction; setShip then
  // rotates the instance around Z), deck +Y → +Z (toward the ortho camera). (Inlined, not a shared const,
  // so these hoisted fns are safe to call during the mesh setup above.)
  function mapOrient() {
    return new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0));
  }
  function makeShipGeometry() { const g = buildHullGeometry(); g.applyMatrix4(mapOrient()); return g; }
  function makeBandsGeometry() { const g = buildBandsGeometry(); g.applyMatrix4(mapOrient()); return g; }

  function setShip(i, wx, wy, angle, sizePx, hex) {
    if (i >= SHIP_MAX) return;   // never write past the instance buffer — overrunning it (count > capacity)
                                 // faults the GPU on mobile → renderer crash / white screen
    const s = sizePx / camera.zoom;
    _p.set(wx, wy, 0); _e.set(0, 0, angle); _q.setFromEuler(_e); _sc.set(s, s, s);   // uniform: 3D hull has depth
    _m.compose(_p, _q, _sc);
    col.set(hex);
    for (const tgt of _shipTargets) { tgt.setMatrixAt(i, _m); if (tgt.userData.ownerColored) tgt.setColorAt(i, col); }
  }

  function pushHit(wx, wy, kind, ship, sizePx = 6) {
    const p = projectWorld(wx, wy);
    shipHits.push({ x: p.x, y: p.y, wx, wy, r: SHIP_HIT_PX, kind, ship, sizePx });
  }

  let _routeSegCount = -1;   // segment count of the geometry currently in routeLine (see buildRoute)
  function buildRoute(st, ship, fromX, fromY, hex) {
    const sp = ship.serverPath;
    const idx = sp ? sp.indexOf(ship.current_node_id) : -1;
    const rest = idx >= 0 ? sp.slice(idx + 1) : (ship.next_hop_node_id != null ? [ship.next_hop_node_id] : []);
    const pts = [fromX, fromY, 0];
    for (const id of rest) { const c = st.nodeCoords[id]; if (c) pts.push(c.x, c.y, 0); }
    if (pts.length < 6) { routeLine.visible = false; return; }
    // When the segment count changes (hop advance / redirect), give routeLine a FRESH geometry. Reusing
    // one Line2 across different-length setPositions leaves the instanced draw count pinned to the previous
    // route's length (LineSegments2 draws min(geometry.instanceCount, instanceStart.count)), so a longer new
    // route renders truncated until a page refresh rebuilds the scene. Recreate only on count change; reuse
    // for the per-frame position updates (the ship's moving first point) where the count is unchanged.
    const segCount = pts.length / 3 - 1;
    if (segCount !== _routeSegCount) {
      routeLine.geometry.dispose();
      routeLine.geometry = new LineGeometry();
      _routeSegCount = segCount;
    }
    routeLine.geometry.setPositions(pts);
    routeLine.computeLineDistances();
    routeLine.material.dashSize = 4 / camera.zoom;   // keep dashes ~px-constant (distances are world units)
    routeLine.material.gapSize = 6 / camera.zoom;
    routeLine.material.color.set(hex);
    routeLine.visible = true;
  }

  // Bucket the ship list into the same world-cell grid as the nodes (keyed by each ship's current node's
  // coords). Called only when the list ref changes, so the cost is O(fleet) once per refresh, not per frame.
  function rebuildShipGrid(ships, nc) {
    _shipGrid = new Map();
    for (const m of ships) {
      const c = nc[m.current_node_id]; if (!c) continue;
      const key = Math.floor(c.x / GRID_CELL) + ',' + Math.floor(c.y / GRID_CELL);
      let b = _shipGrid.get(key); if (!b) { b = []; _shipGrid.set(key, b); }
      b.push(m);
    }
    _shipGridRef = ships;
  }

  function updateShips() {
    // LOD cross-fade fraction — the SAME curve the dive globes use (the on-screen globe diameter ramped past
    // the dot size), so ship flat→3D fades in lockstep with planet dot→globe. 0 = flat arrowhead, 1 = 3D hull.
    // Gate it behind the SAME zoom-scale threshold the globes use (DIVE_START): below it planets are still flat
    // dots, so the ship must stay a flat arrowhead too — otherwise the 3D hull pops in well before the globes.
    const side = Math.min(Math.min(W, H) * DIVE_MAX_FRAC, MIN_GLOBE_SPACING * camera.zoom);
    const op = getScale() < DIVE_START ? 0 : clamp01((side - NODE_PX * 1.4) / (NODE_PX * 2));
    _shipLodOp = op;
    shipFlat.material.opacity = 1 - op;
    shipMesh.material.opacity = op;
    shipBands.material.opacity = op;
    _shipTargets.length = 0;
    if (op < 0.999) _shipTargets.push(shipFlat); else shipFlat.count = 0;
    if (op > 0.001) _shipTargets.push(shipMesh, shipBands); else { shipMesh.count = 0; shipBands.count = 0; }
    const st = deps.getState(); if (!st) { shipMesh.count = 0; shipBands.count = 0; shipFlat.count = 0; return; }
    const nc = st.nodeCoords;
    const now = deps.now ? deps.now() : Date.now() / 1000;
    const ownHex = deps.ownColor ? deps.ownColor() : '#00b4d8';
    const clusterMin = clusterMinForScale(getScale(), deps.clusterMin || 4);   // dissolves as you zoom in
    // Orbit just outside the drawn globe so a zoomed-in planet doesn't swallow its orbiting ships.
    const radiusPx = Math.max(ORBIT_RADIUS_PX, diveGlobeRadiusPx() + 6);   // on-screen orbit radius
    const radius = radiusPx / camera.zoom;                                // world units
    // Zoom-aware orbit speed: integrate the shared angle with an angular velocity ∝ 1/radius, so the LINEAR
    // on-screen motion stays ~constant — ships orbit slowly when zoomed in (big orbit) and quickly when
    // zoomed out (tiny orbit). dt is clamped so a paused/backgrounded loop doesn't make the angle jump.
    const _tnow = Date.now();
    const _dtOrb = _orbitLastT ? Math.min(0.1, (_tnow - _orbitLastT) / 1000) : 0;
    _orbitLastT = _tnow;
    _orbitPhase += (ORBIT_LINEAR_PXPS / radiusPx) * _dtOrb;
    const phase = _orbitPhase;                       // shared orbit angle (rad)
    shipHits = []; clusterHits = [];
    _jumpFxAnchor = null;   // re-captured below if a drawn ship is charging a jump
    shipNodeIds.clear();
    if (st.ship && st.ship.current_node_id != null) shipNodeIds.add(st.ship.current_node_id);
    let i = 0;

    // Cull foreign ships to the viewport (+ margin) via the ship grid: a stress galaxy holds far more ships
    // than the instance budget (and than we can process per frame), so only the on-screen ones are
    // grouped/drawn. shipNodeIds (label "ship-here" gating) is built here too — only visible nodes get
    // labels, so off-screen is moot. The grid is rebuilt only when the ship list ref changes (below).
    const ships = st.visibleShips || [];
    if (ships !== _shipGridRef) rebuildShipGrid(ships, nc);
    const vb = _viewBounds(120);
    const cx0 = Math.floor(vb.x0 / GRID_CELL), cx1 = Math.floor(vb.x1 / GRID_CELL);
    const cy0 = Math.floor(vb.y0 / GRID_CELL), cy1 = Math.floor(vb.y1 / GRID_CELL);
    const groups = new Map(), traveling = [];
    for (let cx = cx0; cx <= cx1; cx++) for (let cy = cy0; cy <= cy1; cy++) {
      const bucket = _shipGrid.get(cx + ',' + cy); if (!bucket) continue;
      for (const m of bucket) {
      const cur = nc[m.current_node_id]; if (!cur) continue;
      if (cur.x < vb.x0 || cur.x > vb.x1 || cur.y < vb.y0 || cur.y > vb.y1) continue;   // off-screen → skip
      shipNodeIds.add(m.current_node_id);
      const next = (m.arrival_epoch_seconds > 0 && m.next_hop_node_id != null) ? nc[m.next_hop_node_id] : null;
      if (next) { traveling.push({ m, cur, next }); continue; }
      const k = String(m.current_node_id);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(m);
      }
    }
    for (const { m, cur, next } of traveling) {
      const hex = (m.tier === 'intel' && m.owner_id != null) ? playerColor(m.owner_id) : '#7aaabb';
      const dep = m.departure_epoch_seconds, arr = m.arrival_epoch_seconds;
      const frac = m.paused_epoch_seconds ? (arr > dep ? clamp01((m.paused_epoch_seconds - dep) / (arr - dep)) : 0)
                                          : (arr > dep ? clamp01((now - dep) / (arr - dep)) : 1);
      const wx = cur.x + (next.x - cur.x) * frac, wy = cur.y + (next.y - cur.y) * frac;
      setShip(i++, wx, wy, Math.atan2(next.y - cur.y, next.x - cur.x), 6, hex);
      pushHit(wx, wy, 'visible', m);
    }
    for (const [nodeId, group] of groups) {
      const cur = nc[nodeId]; if (!cur) continue;
      if (group.length >= clusterMin) {
        const ang = (phase + (Number(nodeId) % 12) * (Math.PI / 6)) % (Math.PI * 2);
        const wx = cur.x + Math.cos(ang) * radius, wy = cur.y + Math.sin(ang) * radius;
        setShip(i++, wx, wy, ang + Math.PI / 2, 6, (deps.palette && deps.palette.accent) || '#00b4d8');
        const p = projectWorld(wx, wy);
        clusterHits.push({ x: p.x, y: p.y, wx, wy, r: 24, node_id: Number(nodeId), ships: group });
        for (const m of group) pushHit(wx, wy, 'visible', m);
      } else {
        for (const m of group) {
          const hex = (m.tier === 'intel' && m.owner_id != null) ? playerColor(m.owner_id) : '#7aaabb';
          const ang = (phase + (m.id % 12) * (Math.PI / 6)) % (Math.PI * 2);
          const wx = cur.x + Math.cos(ang) * radius, wy = cur.y + Math.sin(ang) * radius;
          setShip(i++, wx, wy, ang + Math.PI / 2, 5, hex);
          pushHit(wx, wy, 'visible', m, 5);
          if ((m.jump_ready_epoch_seconds || 0) > now) _jumpFxAnchor = { x: wx, y: wy, hex, ready: m.jump_ready_epoch_seconds };
        }
      }
    }

    // Own ship on top.
    const ship = st.ship;
    if (ship && ship.arrival_epoch_seconds > 0) {
      const cur = nc[ship.current_node_id];
      // Next hop: prefer the server route, but ONLY when the current node is actually on it. A stale
      // serverPath (kept across an SSE hop update) whose indexOf misses would yield sp[-1+1]=sp[0] — the
      // route's start — pointing the ship backward. Fall back to the authoritative next_hop_node_id.
      const sp = ship.serverPath;
      const spIdx = sp ? sp.indexOf(ship.current_node_id) : -1;
      const nextId = (spIdx >= 0 && sp[spIdx + 1] != null) ? sp[spIdx + 1] : ship.next_hop_node_id;
      const next = nextId != null ? nc[nextId] : null;
      if (cur && next) {
        const dep = ship.departure_epoch_seconds, arr = ship.arrival_epoch_seconds;
        const frac = ship.paused_epoch_seconds ? (arr > dep ? clamp01((ship.paused_epoch_seconds - dep) / (arr - dep)) : 0)
                                               : (arr > dep ? clamp01((now - dep) / (arr - dep)) : 1);
        const wx = cur.x + (next.x - cur.x) * frac, wy = cur.y + (next.y - cur.y) * frac;
        setShip(i++, wx, wy, Math.atan2(next.y - cur.y, next.x - cur.x), 7, ownHex);
        pushHit(wx, wy, 'own', ship, 7);
        buildRoute(st, ship, wx, wy, ownHex);
      } else routeLine.visible = false;
    } else if (ship && ship.current_node_id != null && nc[ship.current_node_id]) {
      const node = nc[ship.current_node_id];
      const ang = phase % (Math.PI * 2);
      const wx = node.x + Math.cos(ang) * radius, wy = node.y + Math.sin(ang) * radius;
      setShip(i++, wx, wy, ang + Math.PI / 2, 5, ownHex);
      pushHit(wx, wy, 'own', ship, 5);
      if ((ship.jump_ready_epoch_seconds || 0) > now) _jumpFxAnchor = { x: wx, y: wy, hex: ownHex, ready: ship.jump_ready_epoch_seconds };
      routeLine.visible = false;
    } else {
      routeLine.visible = false;
    }

    const n = Math.min(i, SHIP_MAX);   // never exceed buffer capacity (drawing more faults the GPU)
    for (const tgt of _shipTargets) {
      tgt.count = n;
      tgt.instanceMatrix.needsUpdate = true;
      if (tgt.instanceColor) tgt.instanceColor.needsUpdate = true;
    }
    updateShipSelection(st);
    updateJumpFx(now);
  }

  function updateShipSelection(st) {
    const sel = st.selected;
    if (!sel || !sel.__shipKind) { shipSelRing.visible = false; return; }
    const hit = shipHits.find(h => sel.__shipKind === 'own' ? h.kind === 'own' : (h.kind === 'visible' && h.ship && sel.ship && h.ship.id === sel.ship.id));
    if (!hit) { shipSelRing.visible = false; return; }
    shipSelRing.position.set(hit.wx, hit.wy, 1);
    // Follow the ship's on-screen size: the marker radius ≈ E·sizePx (E ~1 for the flat arrow → ~2.4 for
    // the 3D hull), interpolated by the LOD fade + a small margin — like the planet ring tracks dot→globe.
    const E = 1.0 + _shipLodOp * 1.4;
    const px = (E * (hit.sizePx || 6) + 4) / camera.zoom; shipSelRing.scale.set(px, px, 1);
    shipSelRing.material.color.set(deps.ownColor ? deps.ownColor() : '#00b4d8');
    shipSelRing.visible = true;
  }

  // ── three.js text-sprite labels: importance priority + collision declutter + eased fades ─────
  // Build candidates (priority + zoom-ramp opacity + measured text size), declutter by collision in
  // screen space, then drive a pooled Sprite per label — positioned in world, scaled to screen-constant
  // px, opacity eased. Rendered in the overlay pass (after globes) so labels sit on top.
  function updateLabels(dt) {
    const st = deps.getState();
    const cands = [];
    if (st) {
      const scale = getScale();
      const selId = selectedNodeId(st.selected);
      const globeR = diveGlobeRadiusPx();   // planet labels sit below the drawn globe, not the dot

      // P4 early-out: below the lowest label-appearance zoom (OWNED_SCALE ramp start) no node label can
      // show, so skip the node pass entirely unless something is selected (its label always shows).
      if (selId != null || scale >= LABEL_FLOOR_SCALE) {
        // Gather lightweight candidates (no texture yet); cap to the top MAX_NODE_LABELS by priority before
        // the expensive textTexture + O(n²) declutter — a dense viewport can hold thousands of owned planets.
        const nodeCands = [];
        forEachNodeInView(130, (slot) => {   // P2: only nodes whose cell overlaps the viewport
          const ni = nodeIndex[slot];
          if (!ni) return;
          const selected = ni.id === selId;
          let zo, priority;
          if (selected) { zo = 1; priority = 1000; }
          else {
            const cap = ni.kind === 'planet' && ni.ref.is_capital;
            const owned = ni.kind === 'planet' && ni.ownerId > 0;
            const shipHere = ni.kind === 'planet' && shipNodeIds.has(ni.id);
            zo = rampUp(scale, (cap || owned || shipHere) ? OWNED_SCALE : NAME_SCALE);
            priority = cap ? 800 : owned ? 600 : shipHere ? 500 : ni.kind === 'planet' ? 300 : 100;
          }
          if (zo <= 0) return;
          const p = projectWorld(ni.x, ni.y);
          if (p.x < -120 || p.y < -60 || p.x > W + 120 || p.y > H + 60) return;   // viewport cull
          nodeCands.push({ ni, selected, zo, priority, cx: p.x, cy: p.y });
        });
        if (nodeCands.length > MAX_NODE_LABELS) {
          nodeCands.sort((a, b) => b.priority - a.priority);
          nodeCands.length = MAX_NODE_LABELS;
        }
        for (const nc of nodeCands) {
          const ni = nc.ni;
          const text = ni.ref.name || (ni.kind === 'node' ? (ni.ref.type || `node ${ni.id}`) : '');
          if (!text) continue;   // unnamed planet → no label
          // Owned-planet labels take the owner's colour (matches the dot); selected stays the bright
          // highlight, unowned planets / plain nodes stay muted.
          const labelColor = nc.selected ? '#d0eaf8'
            : (ni.kind === 'planet' && ni.ownerId > 0 ? playerColor(ni.ownerId) : '#7aaabb');
          const t = textTexture(text, labelColor, nc.selected ? 'bold' : '', nc.selected ? 10 : 9, false);
          const dy = ni.kind === 'planet' ? Math.max(7, globeR + 4) : 7;   // below the globe for planets
          cands.push({ key: 'n' + ni.id, t, wx: ni.x, wy: ni.y, gap: dy, badge: false, priority: nc.priority, zo: nc.zo, cx: nc.cx, cy: nc.cy + dy });
        }
      }

      for (const h of shipHits) {
        const m = h.ship; if (!m || !m.name) continue;
        const own = h.kind === 'own';
        const human = own || !(m.owner_id != null && m.owner_id < 0);
        const zo = own ? 1 : rampUp(scale, human ? OWNED_SCALE : NAME_SCALE);
        if (zo <= 0) continue;
        const color = own ? (deps.ownColor ? deps.ownColor() : '#00b4d8')
          : (m.tier === 'intel' && m.owner_id != null ? playerColor(m.owner_id) : '#7aaabb');
        // Append the owner's faction tag after the ship name, e.g. "Voyager [VOID]".
        const label = m.faction_tag ? `${m.name} [${m.faction_tag}]` : m.name;
        const t = textTexture(label, color, '', 9, false);
        cands.push({ key: 's' + m.id, t, wx: h.wx, wy: h.wy, gap: 11, badge: false, priority: own ? 700 : 400, zo, cx: h.x, cy: h.y + 11 });
      }

      for (const c of clusterHits) {
        const t = textTexture(`🚀×${c.ships.length}`, '#d0eaf8', 'bold', 10, true);
        cands.push({ key: 'c' + c.node_id, t, wx: c.wx, wy: c.wy, gap: 0, badge: true, priority: 900, zo: 1, cx: c.x, cy: c.y });
      }
    }

    const boxes = cands.map(c => ({ id: c.key, left: c.cx - c.t.w / 2, top: c.badge ? c.cy - c.t.h / 2 : c.cy, w: c.t.w, h: c.t.h, priority: c.priority }));
    const shown = layoutLabels(boxes, { padding: 2 });
    const seen = new Set();
    const z = camera.zoom;
    let fading = false;   // any label still easing → P1 keeps full-rate rendering until they settle
    for (const c of cands) {
      seen.add(c.key);
      const s = labelSprite(c.key);
      if (s.spr.material.map !== c.t.tex) { s.spr.material.map = c.t.tex; s.spr.material.needsUpdate = true; }
      const cyW = c.badge ? c.wy : c.wy - (c.gap + c.t.h / 2) / z;   // place below the node, screen-anchored
      s.spr.position.set(c.wx, cyW, 1);
      s.spr.scale.set(c.t.w / z, c.t.h / z, 1);                       // screen-constant px size
      const target = shown.has(c.key) ? c.zo : 0;
      s.op = opacityToward(s.op, target, dt, FADE_RATE);
      if (s.op !== target) fading = true;
      s.spr.material.opacity = s.op;
      s.spr.visible = s.op > 0.01;
    }
    for (const [key, s] of labels) {                                 // fade out labels gone this frame
      if (seen.has(key)) continue;
      s.op = opacityToward(s.op, 0, dt, FADE_RATE);
      s.spr.material.opacity = s.op;
      if (s.op > 0.01) { s.spr.visible = true; fading = true; continue; }
      // Fully faded and not shown this frame → release it. Without this the pool kept a Sprite+material per
      // node ever visited (unbounded on a 35k galaxy: GPU-memory leak + an ever-growing per-frame loop). The
      // shared text texture lives in _texCache (LRU), so only the material is disposed here, not the texture.
      s.spr.visible = false;
      overlayScene.remove(s.spr);
      s.spr.material.dispose();
      labels.delete(key);
    }
    _labelsFading = fading;
  }

  // ── build the drawn graph from the full LOCAL data (once) ─────────────────────────────────────────────
  // The whole galaxy is built into geometry ONCE (positions are static). Pan/zoom never rebuild — they
  // just re-render — so there's no per-pan stutter. Measured ~tens of ms once on a phone; the 35k dots are
  // a single draw call and labels/globes are viewport-culled (P2 grid), so drawing all is cheap per frame.
  function redraw() {
    const st = deps.getState();
    if (!st) return;
    buildNodes(st);
    buildEdgeIndex(st);    // index edges by node; the visible subset is built lazily in render() when shown
    buildPath(st);
    _dirtyRender = true;   // P1: geometry changed → force a render even if otherwise idle
  }

  // Cheap updates that DON'T rebuild the (static) node/edge geometry — so selection and ownership changes
  // don't pay the full build cost on a 35k-node galaxy.
  function redrawPath() {            // selection / route changed: rebuild only the route line + re-render
    const st = deps.getState();
    if (st) buildPath(st);
    _dirtyRender = true;
  }
  function recolor() {               // ownership changed: recolour points IN PLACE + rebuild edge colours
    const st = deps.getState();
    if (!st) return;
    if (nodePoints) {
      const colAttr = nodePoints.geometry.getAttribute('color');
      if (colAttr) {
        for (let k = 0; k < nodeIndex.length; k++) {
          const ni = nodeIndex[k]; if (!ni) continue;
          const oid = ni.kind === 'planet' && ni.ref ? (ni.ref.owner_id || 0) : 0;
          ni.ownerId = oid;
          hex2rgb(oid ? playerColor(oid) : (ni.kind === 'planet' ? gaiaColor : '#7aaabb'), colAttr.array, k * 3);
        }
        colAttr.needsUpdate = true;
      }
    }
    buildSanctuaryStars(st);   // sanctuary flag may have changed (SSE 'planet' delta) → refresh the glow
    _edgesDirty = true;   // territory edge colours follow ownership → rebuild the visible edges in render()
    _dirtyRender = true;
  }

  function buildNodes(st) {
    const planets = st.planets || [];
    const others = st.otherNodes || [];
    const n = planets.length + others.length;
    const pos = new Float32Array(n * 3);
    const colr = new Float32Array(n * 3);
    const fade = new Float32Array(n).fill(1);   // per-point dot opacity (globe fade-in drives its dot to 0)
    nodeIndex = new Array(n);

    let i = 0;
    for (const p of planets) {
      const c = st.nodeCoords[p.node_id]; if (!c) continue;
      pos[i * 3] = c.x; pos[i * 3 + 1] = c.y; pos[i * 3 + 2] = 0;
      hex2rgb(p.owner_id ? playerColor(p.owner_id) : gaiaColor, colr, i * 3);
      nodeIndex[i] = { id: p.node_id, x: c.x, y: c.y, kind: 'planet', ownerId: p.owner_id || 0, ref: p };
      i++;
    }
    for (const nd of others) {
      const c = st.nodeCoords[nd.id]; if (!c) continue;
      pos[i * 3] = c.x; pos[i * 3 + 1] = c.y; pos[i * 3 + 2] = 0;
      hex2rgb('#7aaabb', colr, i * 3);                 // text-muted, matches the old node colour
      nodeIndex[i] = { id: nd.id, x: c.x, y: c.y, kind: 'node', ownerId: 0, ref: nd };
      i++;
    }
    nodeIndex.length = i;

    // P2: bucket nodes into a world-cell grid so the per-frame label/globe/pick passes query only the
    // cells overlapping the viewport (O(visible)) instead of scanning the whole nodeIndex (O(galaxy)).
    // Same loop also indexes nodes by id (_nodeById) so the sel-ring / focusSelected
    // lookups are O(1) instead of a per-frame nodeIndex.find scan over the whole 35k-node galaxy.
    _nodeGrid = new Map();
    _nodeById = new Map();
    for (let k = 0; k < i; k++) {
      const ni = nodeIndex[k]; if (!ni) continue;
      const key = Math.floor(ni.x / GRID_CELL) + ',' + Math.floor(ni.y / GRID_CELL);
      let b = _nodeGrid.get(key); if (!b) { b = []; _nodeGrid.set(key, b); }
      b.push(k);
      _nodeById.set(ni.id, ni);
    }

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos.subarray(0, i * 3), 3));
    g.setAttribute('color', new THREE.BufferAttribute(colr.subarray(0, i * 3), 3));
    g.setAttribute('aFade', new THREE.BufferAttribute(fade.subarray(0, i), 1));
    // The render window rebuilds geometry as you pan; REUSE the material (and the mesh) and only swap the
    // geometry — recreating a ShaderMaterial each rebuild recompiles/leaks GL programs and lost the WebGL
    // context (black screen) after lots of panning. Custom point material: per-point alpha (aFade) so a
    // dot can cross-fade out as its globe fades in.
    if (!_nodeMat) {
      _nodeMat = new THREE.ShaderMaterial({
        uniforms: { map: { value: dotTex }, size: { value: NODE_PX * DPR } },
        vertexShader: `
          attribute vec3 color; attribute float aFade;
          uniform float size; varying vec3 vCol; varying float vFade;
          void main(){ vCol=color; vFade=aFade; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); gl_PointSize=size; }`,
        fragmentShader: `
          uniform sampler2D map; varying vec3 vCol; varying float vFade;
          void main(){ vec4 t=texture2D(map,gl_PointCoord); float a=t.a*vFade; if(a<0.02) discard; gl_FragColor=vec4(vCol*t.rgb,a); }`,
        transparent: true, depthTest: false,
      });
    }
    if (nodePoints) {
      nodePoints.geometry.dispose();
      nodePoints.geometry = g;
    } else {
      nodePoints = new THREE.Points(g, _nodeMat);
      nodePoints.renderOrder = 5;
      scene.add(nodePoints);
    }
    buildSanctuaryStars(st);
  }

  // A soft additive teal halo behind every sanctuary planet so they read as "illuminated" on the map.
  // One Points cloud for all sanctuaries; rebuilt on geometry rebuild (buildNodes) and on recolour (the
  // sanctuary flag changes via an SSE 'planet' delta → colorDirty → recolor).
  function buildSanctuaryStars(st) {
    const sanct = (st.planets || []).filter((p) => p.is_sanctuary && st.nodeCoords[p.node_id]);
    _sanctCount = sanct.length;
    if (!_starMat) {
      // A twinkling 4-point star: per-point aPhase makes each sanctuary sparkle out of sync; uFade hides the
      // star as you zoom into the globe (it's a "from afar" effect). Sharp twinkle curve reads as a star.
      _starMat = new THREE.ShaderMaterial({
        uniforms: { map: { value: starTex }, size: { value: NODE_PX * 3.2 * DPR }, uColor: { value: new THREE.Color('#bdeee6') }, uTime: { value: 0 }, uFade: { value: 1 } },
        vertexShader: `
          attribute float aPhase; uniform float size; uniform float uTime; varying float vTw;
          void main(){
            float tw = pow(0.5 + 0.5*sin(uTime*5.0 + aPhase), 1.6);   // 0..1, sharpened
            vTw = tw;
            gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0);
            gl_PointSize = size * (0.5 + 0.9*tw);
          }`,
        fragmentShader: `
          uniform sampler2D map; uniform vec3 uColor; uniform float uFade; varying float vTw;
          void main(){ vec4 t=texture2D(map,gl_PointCoord); float a=t.a*uFade*(0.15 + 0.85*vTw); if(a<0.01) discard; gl_FragColor=vec4(uColor, a); }`,
        transparent: true, depthTest: false, blending: THREE.AdditiveBlending,
      });
    }
    if (!sanct.length) { if (sanctuaryStar) sanctuaryStar.visible = false; return; }
    const pos = new Float32Array(sanct.length * 3);
    const phase = new Float32Array(sanct.length);
    let i = 0;
    for (const p of sanct) { const c = st.nodeCoords[p.node_id]; pos[i * 3] = c.x; pos[i * 3 + 1] = c.y; pos[i * 3 + 2] = 0; phase[i] = Math.random() * 6.2832; i++; }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));
    if (sanctuaryStar) { sanctuaryStar.geometry.dispose(); sanctuaryStar.geometry = g; sanctuaryStar.visible = true; }
    else { sanctuaryStar = new THREE.Points(g, _starMat); sanctuaryStar.renderOrder = 6; sanctuaryStar.frustumCulled = false; scene.add(sanctuaryStar); }
  }

  // Visible-world rectangle (+ margin px) in world units — shared by the node-grid query and ship culling.
  function _viewBounds(marginPx) {
    const mw = (W / 2 + marginPx) / camera.zoom, mh = (H / 2 + marginPx) / camera.zoom;
    return {
      x0: camera.position.x - mw, x1: camera.position.x + mw,
      y0: camera.position.y - mh, y1: camera.position.y + mh,
    };
  }

  // P2: visit every node whose cell overlaps the viewport (+ margin px), calling cb(slot) with the
  // nodeIndex slot index. Replaces full-nodeIndex scans in the per-frame label/globe passes.
  function forEachNodeInView(marginPx, cb) {
    if (!_nodeGrid) return;
    const { x0, x1, y0, y1 } = _viewBounds(marginPx);
    const cx0 = Math.floor(x0 / GRID_CELL), cx1 = Math.floor(x1 / GRID_CELL);
    const cy0 = Math.floor(y0 / GRID_CELL), cy1 = Math.floor(y1 / GRID_CELL);
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cy = cy0; cy <= cy1; cy++) {
        const b = _nodeGrid.get(cx + ',' + cy); if (!b) continue;
        for (let j = 0; j < b.length; j++) cb(b[j]);
      }
    }
  }

  // Build-once: index every edge by its endpoint node ids so the in-view subset can be gathered through
  // the node grid without scanning all 62k edges each pan.
  function buildEdgeIndex(st) {
    const edges = st.edges || [];
    _allEdges = new Array(edges.length);
    _edgesByNode = new Map();
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      const a = Array.isArray(e) ? e[0] : (e.a_id ?? e.a), b = Array.isArray(e) ? e[1] : (e.b_id ?? e.b);
      _allEdges[i] = [a, b];
      let la = _edgesByNode.get(a); if (!la) { la = []; _edgesByNode.set(a, la); } la.push(i);
      let lb = _edgesByNode.get(b); if (!lb) { lb = []; _edgesByNode.set(b, lb); } lb.push(i);
    }
    _edgesDirty = true; _edgeViewKey = null;
  }

  // Viewport cell-range signature — when it changes, the on-screen edge set has changed and needs a rebuild.
  function _edgeCellKey() {
    const { x0, x1, y0, y1 } = _viewBounds(120);
    return Math.floor(x0 / GRID_CELL) + ',' + Math.floor(x1 / GRID_CELL) + ',' +
           Math.floor(y0 / GRID_CELL) + ',' + Math.floor(y1 / GRID_CELL);
  }

  // Rebuild the edge geometry from ONLY the edges incident to nodes currently in the viewport — so drawing
  // edges costs O(visible) instead of all 62k. Gathered via the node grid; deduped (an edge with both
  // endpoints in view would otherwise be added twice). Drawing all edges when zoomed in tanked the GPU.
  function buildEdgesInView(st) {
    if (!_edgesByNode || !_allEdges) { _edgesDirty = false; return; }
    const nc = st.nodeCoords, owner = st.ownerMap || {};
    const ownedPos = [], faintPos = [], ownedCol = [];
    const seen = new Set();
    forEachNodeInView(120, (slot) => {
      const ni = nodeIndex[slot]; if (!ni) return;
      const list = _edgesByNode.get(ni.id); if (!list) return;
      for (let k = 0; k < list.length; k++) {
        const ei = list[k];
        if (seen.has(ei)) continue; seen.add(ei);
        const e = _allEdges[ei]; const a = e[0], b = e[1];
        const ca = nc[a], cb = nc[b];
        if (!ca || !cb) continue;
        const oa = owner[a], ob = owner[b];
        if (oa && oa === ob) {                          // same-owner: colour the arc as territory
          ownedPos.push(ca.x, ca.y, 0, cb.x, cb.y, 0);
          col.set(playerColor(oa));
          ownedCol.push(col.r, col.g, col.b, col.r, col.g, col.b);
        } else {
          faintPos.push(ca.x, ca.y, 0, cb.x, cb.y, 0);
        }
      }
    });
    edgesOwned = replaceLines(edgesOwned, ownedPos, ownedCol, null, EDGE_OWNED);
    edgesFaint = replaceLines(edgesFaint, faintPos, null, 0xffffff, EDGE_FAINT);
    _edgeViewKey = _edgeCellKey();
    _edgesDirty = false;
  }

  function replaceLines(prev, posArr, colArr, color, opacity) {
    // Background edges are cheap 1px GL LineSegments, NOT fat Line2. The render window rebuilds these as
    // you pan, so REUSE the mesh + material and only swap the geometry — recreating a material each
    // rebuild leaked GL programs and lost the WebGL context (black screen) after lots of panning. Empty →
    // hide (don't dispose). posArr/colArr are segment-pair format, exactly what LineSegments expects.
    if (!posArr.length) { if (prev) prev.visible = false; return prev; }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(posArr, 3));
    if (colArr) g.setAttribute('color', new THREE.Float32BufferAttribute(colArr, 3));
    if (prev) {
      prev.geometry.dispose();
      prev.geometry = g;
      prev.visible = true;
      return prev;
    }
    const matOpts = { transparent: true, opacity, depthTest: false };
    if (colArr) matOpts.vertexColors = true; else matOpts.color = new THREE.Color(color);
    const lines = new THREE.LineSegments(g, new THREE.LineBasicMaterial(matOpts));
    lines.frustumCulled = false;
    lines.renderOrder = 1;
    scene.add(lines);
    return lines;
  }

  function buildPath(st) {
    if (pathLine) {
      scene.remove(pathLine);
      const i = _lineMaterials.indexOf(pathLine.material); if (i >= 0) _lineMaterials.splice(i, 1);
      pathLine.geometry.dispose(); pathLine.material.dispose(); pathLine = null;
    }
    const path = st.path || [];
    if (path.length < 2) return;
    const pts = [];
    for (const id of path) { const c = st.nodeCoords[id]; if (c) pts.push(c.x, c.y, 0); }
    if (pts.length < 6) return;
    const routeHex = deps.routeColor ? deps.routeColor() : '#00b4d8';
    const g = new LineGeometry(); g.setPositions(pts);
    const mat = registerLineMaterial(new LineMaterial({ color: new THREE.Color(routeHex), transparent: true, opacity: 0.85, linewidth: PATH_LINE_PX, worldUnits: false, depthTest: false }));
    pathLine = new Line2(g, mat);
    // renderOrder 7: above the planet dots (5) / sanctuary stars (6) so the path is not hidden by planets.
    pathLine.renderOrder = 7; pathLine.frustumCulled = false;
    scene.add(pathLine);
  }

  // Selection ring (3D outline in the overlay scene): scaled to the planet's current on-screen diameter
  // (dot when far → dive-globe size), so it follows the planet and stays on top of the globe.
  function updateSelRing() {
    const st = deps.getState();
    const selId = selectedNodeId(st && st.selected);
    const ni = (selId != null && _nodeById) ? _nodeById.get(selId) : null;
    if (!ni) { selRing.visible = false; return; }
    const r = (nodeRingDiaPx(ni) / 2) / camera.zoom;   // world radius (unit circle scaled)
    selRing.position.set(ni.x, ni.y, 1);
    selRing.scale.set(r, r, 1);
    selRing.material.color.set(deps.routeColor ? deps.routeColor() : '#00b4d8');
    selRing.visible = true;
  }

  // Diameter (CSS px) of the selection and waypoint rings around a node: it follows the planet's CURRENT
  // drawn size, a dot (NODE_PX) when no globe is shown for it, growing to the live globe size as it fades
  // in. _diveState carries the shared globe diameter (side) + fade-in opacity (op); it's null when zoomed
  // out (everything is a dot). Non-planet nodes are always dots.
  function nodeRingDiaPx(ni) {
    const gs = (ni.kind === 'planet' && _diveState && _diveState.side) ? _diveState : null;
    return (gs ? NODE_PX + (gs.side - NODE_PX) * gs.op : NODE_PX) + 8;
  }

  // Waypoint rings (see WAYPOINT_* above): one per waypoint node in view except the selected one, sized
  // like the selection ring, with the shared opacity eased along a cosine between the floor and the peak.
  function updateWaypointRings(st) {
    const list = (st && st.waypoints) || [];
    if (list !== _wpListRef) { _wpListRef = list; _wpNodeIds = list.map((w) => Number(w.node_id)); }
    const wave = 0.5 + 0.5 * Math.cos((performance.now() / 1000 / WAYPOINT_PULSE_SECS) * Math.PI * 2);
    _wpRingMat.opacity = WAYPOINT_OPACITY_MIN + (WAYPOINT_OPACITY_MAX - WAYPOINT_OPACITY_MIN) * wave;
    const selId = selectedNodeId(st && st.selected);
    const vb = _viewBounds(40);
    let n = 0;
    for (const id of _wpNodeIds) {
      if (selId != null && Number(selId) === id) continue;   // the selection ring replaces it
      const ni = _nodeById ? _nodeById.get(id) : null;
      if (!ni || ni.x < vb.x0 || ni.x > vb.x1 || ni.y < vb.y0 || ni.y > vb.y1) continue;
      let ring = _wpRings[n];
      if (!ring) {
        ring = new Line2(_wpRingGeo, _wpRingMat);
        ring.frustumCulled = false; ring.renderOrder = 31;   // just under the selection ring (32)
        overlayScene.add(ring); _wpRings.push(ring);
      }
      const r = (nodeRingDiaPx(ni) / 2) / camera.zoom;
      ring.position.set(ni.x, ni.y, 1);
      ring.scale.set(r, r, 1);
      ring.visible = true;
      n++;
    }
    for (let k = n; k < _wpRings.length; k++) _wpRings[k].visible = false;
    _wpShown = n;
  }

  function selectedNodeId(sel) {
    if (!sel || sel.__shipKind) return null;
    return sel.node_id ?? sel.id ?? null;
  }

  // ── camera / projection ──────────────────────────────────────────────────────
  function getScale() { return camera.zoom / fitZoom; }

  function fit() {
    const b = deps.getState()?.bounds;
    if (!b) return;
    const cx = b.minX + b.rangeX / 2, cy = b.minY + b.rangeY / 2;
    fitZoom = Math.min(W / b.rangeX, H / b.rangeY) * 0.9;
    camera.zoom = fitZoom;
    camera.position.set(cx, cy, 10);
    camera.updateProjectionMatrix();
  }

  // World -> CSS px relative to the canvas.
  function projectWorld(wx, wy) {
    return { x: (wx - camera.position.x) * camera.zoom + W / 2, y: (camera.position.y - wy) * camera.zoom + H / 2 };
  }

  const controls = createGalaxyControls(camera, inputEl, {
    minZoom: () => fitZoom * MIN_OUT_SCALE, maxZoom: 1e4,
    onChange: () => { deps.onCameraChange && deps.onCameraChange(); },
    onTap: (sx, sy) => deps.onPick && deps.onPick(sx, sy),
    onRightTap: (sx, sy) => deps.onRightPick && deps.onRightPick(sx, sy),
    onDoubleTap: (sx, sy) => (deps.onDoubleTap ? deps.onDoubleTap(sx, sy) : false),
  });

  function setCamera(c) {
    if (!c || !Number.isFinite(c.x) || !Number.isFinite(c.y) || !Number.isFinite(c.zoom) || c.zoom <= 0) return;
    camera.position.set(c.x, c.y, 10); camera.zoom = c.zoom; camera.updateProjectionMatrix(); _dirtyRender = true;
  }
  function getCamera() { return { x: camera.position.x, y: camera.position.y, zoom: camera.zoom }; }

  // ── dot → live 3D globe (in-map dive) ────────────────────────────────────────────
  // GENERAL ZOOM RULE: past DIVE_START, EVERY visible planet's flat dot cross-fades into its LIVE 3D globe,
  // grown/faded in by the available ROOM (so globes never collide) up to DIVE_FULL. One shared globe viewer is
  // re-skinned per planet (planet-viewer.renderPlanetParamsAt) and drawn into that planet's scissor rect,
  // right after the galaxy in the same frame — real 3D on the map, no billboards. Planets just outside the
  // viewport are preloaded (deps.diveParams triggers the prefetch) so they're ready when they scroll in.
  // NOTE: this renders the full globe scene once PER visible planet, so it scales with how many are in view.
  const _diveCand = [];   // reused per frame: on-screen globe candidates { sx, sy, params, idx }
  let _diveState = null;   // { side, alpha } carried from prep → draw within a frame

  // Phase 1 (BEFORE the scene render): gather visible planets, compute each globe's cross-fade, and write the
  // per-node dot opacity (aFade) so each planet's DOT fades out exactly as its GLOBE fades in (and back).
  function prepDiveGlobes() {
    _diveCand.length = 0; _diveState = null;
    const aFade = nodePoints && nodePoints.geometry.getAttribute('aFade');
    if (aFade) aFade.array.fill(1);                          // default: every dot fully visible
    const scale = getScale();
    if (scale < DIVE_WARM) { if (aFade) aFade.needsUpdate = true; return; }
    ensurePlanetField();                                     // build the shared globe viewer once (idempotent)
    const p = clamp01((scale - DIVE_START) / (DIVE_FULL - DIVE_START));
    const z = camera.zoom, px = camera.position.x, py = camera.position.y;
    // Globe size = the threshold node-spacing PROJECTED to screen (MIN_GLOBE_SPACING world units × px-per-world
    // zoom), capped at DIVE_MAX_FRAC of the viewport. So the on-screen diameter equals the on-screen distance
    // of two MIN_GLOBE_SPACING-apart nodes ⇒ nodes that far apart never overlap, and it grows smoothly with
    // zoom (no per-frame neighbour gap → no stepping). Pairs closer than the threshold still touch (the jitter
    // makes a perfect guarantee impossible without microscopic globes), but those are a small minority.
    const side = Math.min(Math.min(W, H) * DIVE_MAX_FRAC, MIN_GLOBE_SPACING * z);
    const mX = W * 0.5, mY = H * 0.5;                         // preload margin
    // P2: only iterate planets whose cell overlaps the viewport (+ preload band) instead of all nodes.
    forEachNodeInView(Math.max(W, H), (idx) => {
      const ni = nodeIndex[idx];
      if (!ni || ni.kind !== 'planet') return;
      const sx = (ni.x - px) * z + W / 2, sy = (py - ni.y) * z + H / 2;   // inline projectWorld (no alloc)
      if (sx < -mX || sx > W + mX || sy < -mY || sy > H + mY) return;     // beyond preload margin
      const params = deps.diveParams ? deps.diveParams(ni.ref) : null;    // triggers prefetch + cached params
      if (!params || p <= 0) return;                           // not fetched yet, or not diving (preload only)
      if (sx < -side || sx > W + side || sy < -side || sy > H + side) return;   // off-screen → preloaded only
      _diveCand.push({ sx, sy, params, idx });
    });
    // Render cap (perf): draw at most the nearest-centre MAX_GLOBES as live 3D globes; the rest keep their
    // flat dots. Each globe is a full sphere render, so a dense view would otherwise tank the frame.
    if (_diveCand.length > MAX_GLOBES) {
      const mx = W / 2, my = H / 2;
      _diveCand.sort((a, b) => ((a.sx - mx) ** 2 + (a.sy - my) ** 2) - ((b.sx - mx) ** 2 + (b.sy - my) ** 2));
      _diveCand.length = MAX_GLOBES;
    }
    // Shared globe size = the pure zoom curve (`side`): smooth and monotonic in zoom, stable on pan. Globes
    // may overlap in dense regions; opacity ramps as the size grows past the dot.
    const drawSide = side;
    const op = clamp01((drawSide - NODE_PX * 1.4) / (NODE_PX * 2));
    if (aFade && op > 0) for (const g of _diveCand) aFade.array[g.idx] = 1 - op;
    if (aFade) aFade.needsUpdate = true;
    _diveState = { side: drawSide, op };
  }

  // Phase 2 (AFTER the scene render): draw every globe at the shared collision-free size, faded in by room.
  function drawDiveGlobes() {
    if (!_diveState) return;
    const { side, op } = _diveState;
    if (!side || op <= 0.01) return;
    for (const g of _diveCand) {
      renderPlanetParamsAt({ left: g.sx - side / 2, top: g.sy - side / 2, width: side, height: side }, g.params, op);
    }
  }

  // Current on-screen planet RADIUS in CSS px: a dot when no globe is shown, growing to the live
  // (gap-limited) globe size as it fades in — the SAME size the globes are drawn at, so the selection
  // ring, the ship orbit and hit-testing all track the real planet. From _diveState (set each render);
  // null when zoomed out ⇒ dot. (Previously this used the theoretical zoom curve, ignoring the gap.)
  function diveGlobeRadiusPx() {
    const dia = (_diveState && _diveState.side) ? NODE_PX + (_diveState.side - NODE_PX) * _diveState.op : NODE_PX;
    return dia / 2;
  }

  // Centre the camera on a world point at fitZoom * scale (1 == whole-galaxy fit). Used for the
  // app's ship/tutorial framing and the recenter button. Pass { animate:true, dur? } to ease there.
  function setView(cx, cy, scale, opts) {
    const zoom = fitZoom * Math.max(1e-6, scale);
    // Shift the target up by half the HUD bottom-inset so the point lands in the centre of the VISIBLE
    // area above the panel, not behind it (inset px → inset/zoom world units; half to centre it).
    const inset = deps.viewInset ? deps.viewInset() : 0;
    const cyAdj = cy - inset / (2 * zoom);
    if (opts && opts.animate) controls.animateTo({ x: cx, y: cyAdj, zoom }, 'frame');
    else { camera.position.set(cx, cyAdj, 10); camera.zoom = zoom; camera.updateProjectionMatrix(); }
  }

  // Enable/disable pan/zoom gestures.
  function setInteractive(b) { if (b) controls.enable(); else controls.disable(); }

  // Centre the camera on the selected node at fitZoom * scaleMul. Pass { animate:true, dur? } to ease.
  function focusSelected(scaleMul, opts) {
    const st = deps.getState();
    const selId = selectedNodeId(st && st.selected);
    const ni = (selId != null && _nodeById) ? _nodeById.get(selId) : null;
    if (!ni) return false;
    const zoom = fitZoom * scaleMul;
    if (opts && opts.animate) controls.animateTo({ x: ni.x, y: ni.y, zoom }, 'frame');
    else { camera.position.set(ni.x, ni.y, 10); camera.zoom = zoom; camera.updateProjectionMatrix(); }
    return true;
  }

  // Animate an eased zoom into the selected planet up to the full-dive scale (triggers the dive
  // cross-fade once getScale() crosses DIVE_FULL). Used by the double-tap-on-selected-planet gesture.
  function diveToSelected() { return focusSelected(DIVE_FULL, { animate: true }); }

  // ── optional FPS counter overlay (enabled with ?fps in the URL, or localStorage ballfps=1) ─────────
  // Self-contained dev badge: a fixed DOM element updated from tick() with a smoothed (EMA) frame rate.
  // tick() runs every animation frame while the map loop is active, so this reflects the real cadence
  // during pan/zoom (the P1 governor renders every frame at need===2). No-op unless explicitly enabled.
  const _fpsOn = (() => {
    try { return /[?&]fps\b/.test(location.search) || localStorage.getItem('ballfps') === '1'; }
    catch { return false; }
  })();
  let _fpsEl = null, _fpsTimer = null, _tickCount = 0, _lastTickSample = 0, _renderCount = 0, _lastRenderSample = 0;
  // Per-phase render profiler (only when ?fps): sums ms spent in each render sub-step, averaged per frame
  // by the overlay timer, so the bottleneck shows as a number instead of a guess. NOTE: GPU work is async,
  // so the renderer.render() timings capture CPU command submission (incl. per-globe draw calls), not GPU
  // execution — a big number is CPU/draw-call bound; all-small-but-low-fps points at GPU fill/vertex.
  const _prof = { ships: 0, labels: 0, rings: 0, globes: 0, edges: 0, scene: 0, glb: 0, ov: 0, n: 0 };
  let _profT = 0;
  function _lap(k) { if (!_fpsOn) return; const n = performance.now(); _prof[k] += n - _profT; _profT = n; }
  if (_fpsOn) {
    _fpsEl = document.createElement('div');
    _fpsEl.style.cssText = 'position:fixed;top:8px;right:8px;z-index:9999;padding:3px 7px;border-radius:4px;' +
      'background:rgba(3,8,10,.78);color:#7aaabb;font:12px/1.2 Consolas,"Lucida Console",monospace;pointer-events:none;';
    _fpsEl.textContent = '— fps';
    document.body.appendChild(_fpsEl);
    // Drive the overlay from a TIMER, not the rAF loop, so it KEEPS REPORTING even if the galaxy render
    // loop dies/stalls. (A frozen fps number was itself the clue the loop had stopped — but an in-loop
    // counter can't surface that, nor the ctx counter, because it's frozen with it.) We sample tick()'s
    // heartbeat: no advance over the window ⇒ the loop is stopped, so show LOOP STOPPED instead of a stale fps.
    _fpsTimer = setInterval(() => {
      const dticks = _tickCount - _lastTickSample; _lastTickSample = _tickCount;
      const drend = _renderCount - _lastRenderSample; _lastRenderSample = _renderCount;
      const cs = getContextStats();
      const ctx = cs.lost ? `  ctx L${cs.lost}/R${cs.restored}` : '';
      // Two numbers: DRAW fps (renders/s — this is what stutters; drops below the loop rate when a frame is
      // heavy or the governor throttles to ambient ~30) and the LOOP rate (ticks/s ≈ display refresh, ~60;
      // if it reads 0 the rAF loop itself has stopped). draw < loop ⇒ render-bound; both low ⇒ loop starved.
      // Per-phase avg ms/frame over the window — the biggest number is the bottleneck (sh=ships, lb=labels,
      // gl=globe prep, ed=edges, R=scene render, Gb=globe draw, ov=overlay). Reset each sample.
      let prof = '';
      if (_prof.n > 0) {
        const a = (k) => Math.round((_prof[k] / _prof.n) * 10) / 10;
        prof = ` | sh${a('ships')} lb${a('labels')} gl${a('globes')} ed${a('edges')} R${a('scene')} Gb${a('glb')} ov${a('ov')}`;
        _prof.ships = _prof.labels = _prof.rings = _prof.globes = _prof.edges = _prof.scene = _prof.glb = _prof.ov = _prof.n = 0;
      }
      const zoomTxt = `  z${Math.round(getScale())}`;   // current map scale (1 == whole-galaxy fit)
      _fpsEl.textContent = (dticks === 0
        ? 'LOOP STOPPED'
        : `${Math.round(drend / 0.5)} fps draw · ${Math.round(dticks / 0.5)} loop`) + zoomTxt + ctx + prof;
    }, 500);
  }
  function _updateFps() { _tickCount++; }   // loop heartbeat: once per tick(); the timer samples the rate
  function _markRender() { _renderCount++; }  // once per actual scene render(); the timer derives DRAW fps

  // ── frame loop hook (host drives requestAnimationFrame) ──────────────────────
  // Split into tick (cheap, every rAF) + render (heavy, gated by the host's P1 governor). tick advances
  // the camera (anim/inertia) and the frustum sync, then returns a "need" level: 2 = full-rate (camera
  // moving, a ship travelling, labels still fading, or geometry just changed), 1 = ambient (ships present
  // → orbit, or globes visible → spin; fine at ~30fps), 0 = nothing animating (skip rendering entirely).
  function tick(dt) {
    _updateFps();                                // optional ?fps overlay heartbeat (sampled by its own timer)
    // Keep the camera frustum synced to the live map-area rect (handles panel/resize without waiting
    // for a resize event), so projectWorld and the scissor render stay aligned.
    const r = _rect();
    if (r.width > 0 && (Math.abs(r.width - W) > 0.5 || Math.abs(r.height - H) > 0.5)) {
      W = r.width; H = r.height;
      camera.left = -W / 2; camera.right = W / 2; camera.top = H / 2; camera.bottom = -H / 2;
      camera.updateProjectionMatrix();
      for (const m of _lineMaterials) m.resolution.set(W, H);   // fat lines need px resolution in sync
      _dirtyRender = true;
    }
    controls.update(dt || 0);                    // progress anim/inertia (sets _camMoved via fireChange)
    // Clamp the camera to the galaxy bounds (+ half a viewport): with the render window, panning into the
    // empty void beyond the galaxy would leave the window with NO nodes → a black screen with nothing to
    // pan back to. Keeping the camera over the galaxy guarantees the window always overlaps nodes.
    const _b = deps.getState() && deps.getState().bounds;
    if (_b) {
      const padX = (W * 0.5) / camera.zoom, padY = (H * 0.5) / camera.zoom;
      const minX = _b.minX - padX, maxX = _b.minX + _b.rangeX + padX;
      const minY = _b.minY - padY, maxY = _b.minY + _b.rangeY + padY;
      const cx = Math.min(maxX, Math.max(minX, camera.position.x));
      const cy = Math.min(maxY, Math.max(minY, camera.position.y));
      if (cx !== camera.position.x || cy !== camera.position.y) { camera.position.x = cx; camera.position.y = cy; camera.updateProjectionMatrix(); }
    }
    const moved = controls.consumeMoved();
    let need = (_dirtyRender || moved || _labelsFading) ? 2 : 0;
    const st = deps.getState();
    // Any ship present (own ship orbiting/docked, or foreign ships orbiting/travelling) → FULL rate. Ships
    // are constantly in motion (orbit, travel), and showing that motion at the ambient 30fps ghosts/doubles
    // on high-refresh phones (eye-straining). The orbit is the moving element, so render it at display rate.
    if (need < 2 && st && (st.ship || (st.visibleShips && st.visibleShips.length))) need = 2;
    // Globes visible (zoomed in) → also full rate, so nothing animates at the old ambient 30fps — everything
    // renders at the display rate (aligned). Truly idle (zoomed out, no ships) still returns 0 → no render.
    if (need < 2 && getScale() >= DIVE_WARM) need = 2;
    // Sanctuary star twinkles — keep an ambient (~30fps) render going while it's on screen.
    if (need < 1 && sanctuaryStar && sanctuaryStar.visible) need = 1;
    // Waypoint rings pulse — likewise keep an ambient render going while any is on screen.
    if (need < 1 && _wpShown > 0) need = 1;
    return need;
  }

  function render(dt) {
    const r = _rect();
    if (_fpsOn) _profT = performance.now();
    if (_starMat && sanctuaryStar && _sanctCount > 0) {
      const fade = clamp01(1 - (getScale() - DIVE_START) / (DIVE_FULL - DIVE_START));   // twinkle from afar; gone at the globe
      sanctuaryStar.visible = fade > 0.01;
      if (sanctuaryStar.visible) { _starMat.uniforms.uTime.value = performance.now() / 1000; _starMat.uniforms.uFade.value = fade; }
    } else if (sanctuaryStar) {
      sanctuaryStar.visible = false;
    }
    prepDiveGlobes();                            _lap('globes');    // globe size/opacity (_diveState) FIRST, so
    updateShips();                               _lap('ships');     // the ship orbit, labels and selection ring
    updateLabels(dt || 0);                       _lap('labels');    // all track the real planet size this frame
    updateSelRing();                             // (reads _diveState via diveGlobeRadiusPx / shared size)
    updateWaypointRings(deps.getState());        _lap('rings');
    // Wide-zoom edge LOD: below this scale the connection lines are an unreadable criss-cross, so hide
    // them. Above it, (re)build the VISIBLE edge subset only when the on-screen cell range changed (panned
    // into new cells) or ownership/topology is dirty — so we never draw or even gather all 62k edges.
    const showEdges = getScale() >= EDGE_DRAW_MIN_SCALE;
    if (showEdges) {
      // (Re)build the visible subset when panning into new cells or when dirty; otherwise keep the last
      // build. Visibility of each mesh is set by replaceLines (a mesh is hidden when its subset is empty).
      const stE = deps.getState();
      if (stE && (_edgesDirty || _edgeCellKey() !== _edgeViewKey)) buildEdgesInView(stE);
    } else {
      if (edgesOwned) edgesOwned.visible = false;
      if (edgesFaint) edgesFaint.visible = false;
      _edgeViewKey = null;   // force a rebuild (→ correct visibility) next time edges are shown
    }
    _lap('edges');
    if (!setViewportRect(r)) return;             // map area off-screen — retry next render (keep _dirtyRender)
    _dirtyRender = false;
    _markRender();                               // count an actual draw (DRAW fps in the ?fps overlay)
    renderer.autoClear = false;
    renderer.setClearColor(0x000000, 0);         // galaxy stays transparent (the planet view sets it opaque)
    renderer.clear(true, true, true);            // clear just this scissor box
    renderer.render(scene, camera);              _lap('scene');   // graph (nodes/edges/ships/route)
    drawDiveGlobes();                            _lap('glb');     // live 3D globes, scissored per planet
    setViewportRect(r);                          // reset the full scissor for the overlay pass
    renderer.clearDepth();                       // fresh depth so the lit 3D ships self-occlude yet stay on top
    renderer.render(overlayScene, camera);       _lap('ov');      // labels + selection ring + marker
    if (_fpsOn) _prof.n++;
  }

  function resize() {
    const r = _rect(); W = Math.max(1, r.width); H = Math.max(1, r.height);
    camera.left = -W / 2; camera.right = W / 2; camera.top = H / 2; camera.bottom = -H / 2;
    camera.updateProjectionMatrix();
    for (const m of _lineMaterials) m.resolution.set(W, H);
    _dirtyRender = true;   // P1: force a render after a resize
  }

  // After a WebGL context restore, rebuild the galaxy geometry (fresh GPU upload) and force a render.
  const _offRestore = onContextRestore(() => { redraw(); });

  function destroy() {
    _offRestore();
    if (_fpsTimer) clearInterval(_fpsTimer);
    if (_fpsEl && _fpsEl.parentNode) _fpsEl.parentNode.removeChild(_fpsEl);
    controls.dispose();
    [nodePoints, sanctuaryStar, edgesOwned, edgesFaint, pathLine, shipMesh, routeLine, shipSelRing, selRing].forEach(o => {
      if (!o) return; scene.remove(o); overlayScene.remove(o); o.geometry?.dispose?.(); o.material?.dispose?.();
    });
    for (const ring of _wpRings) overlayScene.remove(ring);   // shared geometry/material, disposed once below
    _wpRings.length = 0;
    _wpRingGeo.dispose(); _wpRingMat.dispose();
    for (const s of labels.values()) { overlayScene.remove(s.spr); s.spr.material.dispose(); }
    labels.clear();
    for (const e of _texCache.values()) e.tex.dispose();
    _texCache.clear();
    dotTex.dispose();
    starTex.dispose();
    clearStage();   // the renderer is shared (owned by webgl-stage); just clear the galaxy's last frame
  }

  resize();
  return {
    redraw, redrawPath, recolor, tick, render, fit, resize, destroy, setCamera, getCamera, getScale, projectWorld,
    clear: () => clearStage(),   // wipe the galaxy's last frame from the shared canvas (e.g. on the planet screen)
    screenToWorld: controls.screenToWorld,
    focusSelected, diveToSelected, setView, setInteractive, diveGlobeRadiusPx,
    get nodeIndex() { return nodeIndex; },
    getShipHits() { return shipHits; },
    getClusterHits() { return clusterHits; },
  };
}

export { createGalaxyScene };
