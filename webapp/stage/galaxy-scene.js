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
 *   getState():   { planets, otherNodes, edges, nodeCoords, bounds, ownerMap, selected, path }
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
import { getRenderer, getCanvas, stageSize, setViewportRect, clearStage, onContextRestore } from './webgl-stage.js';

// Scale tiers for zoom-gating. getScale() returns zoom / fitZoom, where "1.0 == whole-galaxy fit",
// so these thresholds are independent of pixel size.
const NODE_PX = 7;               // dot diameter in CSS px — uniform, soft-edged (the spike's look)
const EDGE_FAINT = 0.08;         // unowned / cross-owner edges (faint base)
const EDGE_OWNED = 0.45;         // both endpoints same owner — owner-coloured "territory" arcs
const ORBIT_RADIUS_PX = 11;      // ship orbit offset from a node centre (px)
const SHIP_HIT_PX = 22;          // tap radius for ship markers (px)
const NAME_SCALE = 6;            // show ALL names at/after this scale (old MAP_NAME_MIN_SCALE)
const OWNED_SCALE = 1.3;         // show owned/capital/ship-here planet names at/after this scale
const LABEL_FLOOR_SCALE = 0.97;  // below this no node label can ramp in (OWNED_SCALE's fade start) → skip the pass
const MAX_NODE_LABELS = 100;     // cap candidates fed to the O(n²) declutter (only ~dozens ever show) — a
                                 // dense viewport can hold thousands of owned planets, which stuttered the pan
const DIVE_START = 10;           // scale where the billboard starts cross-fading into the 3D globe
const DIVE_FULL = 52;            // scale where the globe is fully grown (wide band = gradual, no jump)
const MIN_OUT_SCALE = 0.7;       // furthest zoom-out: camera.zoom floor = fitZoom * this (1.0 == fit)
const DIVE_FADE = 0.7;           // dive progress over which the globe cross-fades in (fully opaque by 0.7)
const DIVE_MAX_FRAC = 0.45;      // globe's max on-map size as a fraction of min(viewport W,H)
const DIVE_WARM = DIVE_START * 0.8;   // pre-fetch + pre-build the globe below this scale (before it shows)
const GRID_CELL = 320;           // world units per spatial-grid cell (P2): buckets nodes for viewport queries
const EDGE_DRAW_MIN_SCALE = 2.5; // below this map scale the (local) edges are hidden — a blur when zoomed out
const MAX_GLOBES = 20;           // cap live globes drawn per frame — each is a full sphere render; the O(cand²)
                                 // cross-fade + per-globe draw stuttered the zoom when hundreds were in view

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

  // Overlay scene: labels (text sprites), the selection ring and the onboarding marker render here in a
  // pass AFTER the dive globes (all depthTest:false), so they sit on top of the globes. Being inside the
  // WebGL canvas they also sit behind the opaque DOM HUD panels naturally — no z-index juggling.
  const overlayScene = new THREE.Scene();
  const FADE_RATE = 13;            // opacity easing speed (per second)

  // Text → CanvasTexture cache: drawn once per text+style at DPR (crisp), reused every frame.
  const _texCache = new Map();
  function roundRectPath(g, x, y, w, h, r) {
    g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r);
    g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
  }
  function textTexture(text, color, weight, fontPx, badge) {
    const key = `${badge ? 'b' : 't'}|${fontPx}|${weight}|${color}|${text}`;
    let e = _texCache.get(key);
    if (e) return e;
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
  let _nodeById = null;            // node id → nodeIndex entry, for O(1) lookups (sel ring / onboarding marker)
  let edgesOwned = null, edgesFaint = null;   // two LineSegments2 (fat lines)
  let pathLine = null;             // selected ship/route path
  // Fat-line (Line2) materials render lines as antialiased, joined, width-controllable quads — no 1px
  // GL-line aliasing or joint gaps. Each needs its pixel resolution kept in sync with the map-area size.
  const _lineMaterials = [];
  const RING_LINE_PX = 1.8, PATH_LINE_PX = 2.2, ROUTE_LINE_PX = 2.2, EDGE_LINE_PX = 1.2;
  function registerLineMaterial(m) { m.resolution.set(Math.max(1, W), Math.max(1, H)); _lineMaterials.push(m); return m; }
  // Selection/onboarding rings are smooth, constant-width fat-line circles (Line2), not 1px GL line
  // loops — no aliasing or joint gaps at any size. Scaled per frame to the planet's on-screen radius.
  const selRing = makeFatCircle(0x00b4d8);
  selRing.visible = false; overlayScene.add(selRing);
  const onbRing = makeFatCircle(0xd69a2d);
  onbRing.visible = false; overlayScene.add(onbRing);

  function makeRing(color) {
    const g = new THREE.RingGeometry(0.82, 1.0, 32);
    const m = new THREE.MeshBasicMaterial({ color, transparent: true, side: THREE.DoubleSide, depthTest: false });
    const mesh = new THREE.Mesh(g, m);
    mesh.renderOrder = 10;
    return mesh;
  }

  // Unit-circle outline (radius 1) as a closed fat line — scaled per frame to a world radius, keeping a
  // constant pixel width and smooth (antialiased, gap-free) edges at any size.
  function makeFatCircle(colorHex) {
    const N = 64, pts = [];
    for (let i = 0; i <= N; i++) { const a = (i / N) * Math.PI * 2; pts.push(Math.cos(a), Math.sin(a), 0); }
    const g = new LineGeometry(); g.setPositions(pts);
    const mat = registerLineMaterial(new LineMaterial({ color: new THREE.Color(colorHex), transparent: true, linewidth: RING_LINE_PX, worldUnits: false, depthTest: false }));
    const line = new Line2(g, mat);
    line.frustumCulled = false; line.renderOrder = 32;
    return line;
  }

  const col = new THREE.Color();
  const hex2rgb = (hex, out, i) => { col.set(hex); out[i] = col.r; out[i + 1] = col.g; out[i + 2] = col.b; };
  const clamp01 = v => (v < 0 ? 0 : v > 1 ? 1 : v);

  // ── ship layer (native three.js objects) ─────────────────────────────────────
  // A handful of ships redrawn every frame: own ship (orbit when docked, interpolating with a dashed
  // route in transit), foreign ships (orbiting/travelling), and clusters. Markers are one InstancedMesh
  // of unit arrowheads scaled to px/zoom; ship NAME / "×N" text is the HTML label layer (Step 3). Hit
  // regions are rebuilt each frame for the host's tap picking.
  const SHIP_MAX = 1024;
  const shipMesh = new THREE.InstancedMesh(makeShipGeometry(), new THREE.MeshBasicMaterial({ depthTest: false, side: THREE.DoubleSide }), SHIP_MAX);
  shipMesh.count = 0; shipMesh.frustumCulled = false; shipMesh.renderOrder = 20;
  scene.add(shipMesh);

  const routeLine = new Line2(new LineGeometry(), registerLineMaterial(new LineMaterial({
    color: new THREE.Color('#00b4d8'), transparent: true, opacity: 0.6, linewidth: ROUTE_LINE_PX, worldUnits: false,
    dashed: true, dashSize: 1, gapSize: 1, depthTest: false })));
  routeLine.visible = false; routeLine.frustumCulled = false; routeLine.renderOrder = 3;
  scene.add(routeLine);

  const shipSelRing = makeRing(0x00b4d8); shipSelRing.visible = false; shipSelRing.renderOrder = 21; scene.add(shipSelRing);

  let shipHits = [], clusterHits = [];
  let _labelsFading = false;       // P1: any label opacity still easing this frame → keep rendering full-rate
  let _dirtyRender = true;         // P1: a one-off redraw/resize happened → force one render even if idle
  const shipNodeIds = new Set();   // nodes that currently host a ship (for "ship-here" label gating)
  const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _sc = new THREE.Vector3();

  function makeShipGeometry() {
    // Unit arrowhead pointing +x (matches the old canvas marker), two triangles.
    const v = new Float32Array([1, 0, 0, -0.65, -0.55, 0, -0.35, 0, 0,  1, 0, 0, -0.35, 0, 0, -0.65, 0.55, 0]);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(v, 3));
    return g;
  }

  function setShip(i, wx, wy, angle, sizePx, hex) {
    const s = sizePx / camera.zoom;
    _p.set(wx, wy, 0); _e.set(0, 0, angle); _q.setFromEuler(_e); _sc.set(s, s, 1);
    _m.compose(_p, _q, _sc);
    shipMesh.setMatrixAt(i, _m);
    col.set(hex); shipMesh.setColorAt(i, col);
  }

  function pushHit(wx, wy, kind, ship) {
    const p = projectWorld(wx, wy);
    shipHits.push({ x: p.x, y: p.y, wx, wy, r: SHIP_HIT_PX, kind, ship });
  }

  function buildRoute(st, ship, fromX, fromY, hex) {
    const sp = ship.serverPath;
    const idx = sp ? sp.indexOf(ship.current_node_id) : -1;
    const rest = idx >= 0 ? sp.slice(idx + 1) : (ship.next_hop_node_id != null ? [ship.next_hop_node_id] : []);
    const pts = [fromX, fromY, 0];
    for (const id of rest) { const c = st.nodeCoords[id]; if (c) pts.push(c.x, c.y, 0); }
    if (pts.length < 6) { routeLine.visible = false; return; }
    routeLine.geometry.setPositions(pts);
    routeLine.computeLineDistances();
    routeLine.material.dashSize = 4 / camera.zoom;   // keep dashes ~px-constant (distances are world units)
    routeLine.material.gapSize = 6 / camera.zoom;
    routeLine.material.color.set(hex);
    routeLine.visible = true;
  }

  function updateShips() {
    const st = deps.getState(); if (!st) { shipMesh.count = 0; return; }
    const nc = st.nodeCoords;
    const now = deps.now ? deps.now() : Date.now() / 1000;
    const phase = Date.now() / 1200;                 // shared orbit phase
    const ownHex = deps.ownColor ? deps.ownColor() : '#00b4d8';
    const clusterMin = clusterMinForScale(getScale(), deps.clusterMin || 4);   // dissolves as you zoom in
    // Orbit just outside the drawn globe so a zoomed-in planet doesn't swallow its orbiting ships.
    const radius = Math.max(ORBIT_RADIUS_PX, diveGlobeRadiusPx() + 6) / camera.zoom;
    shipHits = []; clusterHits = [];
    shipNodeIds.clear();
    for (const m of (st.visibleShips || [])) if (m.current_node_id != null) shipNodeIds.add(m.current_node_id);
    if (st.ship && st.ship.current_node_id != null) shipNodeIds.add(st.ship.current_node_id);
    let i = 0;

    // Foreign ships: group stationary by node, separate travellers.
    const groups = new Map(), traveling = [];
    for (const m of (st.visibleShips || [])) {
      const cur = nc[m.current_node_id]; if (!cur) continue;
      const next = (m.arrival_epoch_seconds > 0 && m.next_hop_node_id != null) ? nc[m.next_hop_node_id] : null;
      if (next) { traveling.push({ m, cur, next }); continue; }
      const k = String(m.current_node_id);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(m);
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
          pushHit(wx, wy, 'visible', m);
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
        pushHit(wx, wy, 'own', ship);
        buildRoute(st, ship, wx, wy, ownHex);
      } else routeLine.visible = false;
    } else if (ship && ship.current_node_id != null && nc[ship.current_node_id]) {
      const node = nc[ship.current_node_id];
      const ang = phase % (Math.PI * 2);
      const wx = node.x + Math.cos(ang) * radius, wy = node.y + Math.sin(ang) * radius;
      setShip(i++, wx, wy, ang + Math.PI / 2, 5, ownHex);
      pushHit(wx, wy, 'own', ship);
      routeLine.visible = false;
    } else {
      routeLine.visible = false;
    }

    shipMesh.count = i;
    shipMesh.instanceMatrix.needsUpdate = true;
    if (shipMesh.instanceColor) shipMesh.instanceColor.needsUpdate = true;
    updateShipSelection(st);
  }

  function updateShipSelection(st) {
    const sel = st.selected;
    if (!sel || !sel.__shipKind) { shipSelRing.visible = false; return; }
    const hit = shipHits.find(h => sel.__shipKind === 'own' ? h.kind === 'own' : (h.kind === 'visible' && h.ship && sel.ship && h.ship.id === sel.ship.id));
    if (!hit) { shipSelRing.visible = false; return; }
    shipSelRing.position.set(hit.wx, hit.wy, 1);
    const px = 11 / camera.zoom; shipSelRing.scale.set(px, px, 1);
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
          const t = textTexture(text, nc.selected ? '#d0eaf8' : '#7aaabb', nc.selected ? 'bold' : '', nc.selected ? 10 : 9, false);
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
        const t = textTexture(m.name, color, '', 9, false);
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
      if (s.op !== 0) fading = true;
      s.spr.material.opacity = s.op;
      s.spr.visible = s.op > 0.01;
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
    buildEdges(st);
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
    buildEdges(st);   // territory edge colours follow ownership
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
    // Same loop also indexes nodes by id (_nodeById) so the sel-ring / onboarding-marker / focusSelected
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
  }

  // P2: visit every node whose cell overlaps the viewport (+ margin px), calling cb(slot) with the
  // nodeIndex slot index. Replaces full-nodeIndex scans in the per-frame label/globe passes.
  function forEachNodeInView(marginPx, cb) {
    if (!_nodeGrid) return;
    const mw = (W / 2 + marginPx) / camera.zoom, mh = (H / 2 + marginPx) / camera.zoom;
    const x0 = camera.position.x - mw, x1 = camera.position.x + mw;
    const y0 = camera.position.y - mh, y1 = camera.position.y + mh;
    const cx0 = Math.floor(x0 / GRID_CELL), cx1 = Math.floor(x1 / GRID_CELL);
    const cy0 = Math.floor(y0 / GRID_CELL), cy1 = Math.floor(y1 / GRID_CELL);
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cy = cy0; cy <= cy1; cy++) {
        const b = _nodeGrid.get(cx + ',' + cy); if (!b) continue;
        for (let j = 0; j < b.length; j++) cb(b[j]);
      }
    }
  }

  function buildEdges(st) {
    const edges = st.edges || [];
    const nc = st.nodeCoords, owner = st.ownerMap || {};
    const ownedPos = [], faintPos = [], ownedCol = [];
    for (const e of edges) {
      const a = Array.isArray(e) ? e[0] : (e.a_id ?? e.a), b = Array.isArray(e) ? e[1] : (e.b_id ?? e.b);
      const ca = nc[a], cb = nc[b];
      if (!ca || !cb) continue;
      const oa = owner[a], ob = owner[b];
      if (oa && oa === ob) {                            // same-owner: colour the arc as territory
        ownedPos.push(ca.x, ca.y, 0, cb.x, cb.y, 0);
        col.set(playerColor(oa));
        ownedCol.push(col.r, col.g, col.b, col.r, col.g, col.b);
      } else {
        faintPos.push(ca.x, ca.y, 0, cb.x, cb.y, 0);
      }
    }
    edgesOwned = replaceLines(edgesOwned, ownedPos, ownedCol, null, EDGE_OWNED);
    edgesFaint = replaceLines(edgesFaint, faintPos, null, 0xffffff, EDGE_FAINT);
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
    pathLine.renderOrder = 2; pathLine.frustumCulled = false;
    scene.add(pathLine);
  }

  // Selection ring (3D outline in the overlay scene): scaled to the planet's current on-screen diameter
  // (dot when far → dive-globe size), so it follows the planet and stays on top of the globe.
  function updateSelRing() {
    const st = deps.getState();
    const selId = selectedNodeId(st && st.selected);
    const ni = (selId != null && _nodeById) ? _nodeById.get(selId) : null;
    if (!ni) { selRing.visible = false; return; }
    const p = clamp01((getScale() - DIVE_START) / (DIVE_FULL - DIVE_START));
    const dia = NODE_PX + (Math.min(W, H) * DIVE_MAX_FRAC - NODE_PX) * Math.pow(p, 1.3) + 8;
    const r = (dia / 2) / camera.zoom;   // world radius (unit circle scaled)
    selRing.position.set(ni.x, ni.y, 1);
    selRing.scale.set(r, r, 1);
    selRing.material.color.set(deps.routeColor ? deps.routeColor() : '#00b4d8');
    selRing.visible = true;
  }

  // Onboarding target marker (3D pulsing outline) at the guided planet, shown when the host reports a
  // map onboarding beat (deps.onboardingTarget). The tap is handled by the engine's pick.
  function updateOnbMarker() {
    const id = deps.onboardingTarget ? deps.onboardingTarget() : null;
    const ni = (id != null && _nodeById) ? _nodeById.get(id) : null;
    if (!ni) { onbRing.visible = false; return; }
    const t = deps.now ? deps.now() : Date.now() / 1000;
    const pulse = 0.5 + 0.5 * Math.sin(t * 4);
    const r = ((NODE_PX + 14) + pulse * 10) / camera.zoom;
    onbRing.position.set(ni.x, ni.y, 1);
    onbRing.scale.set(r, r, 1);
    onbRing.material.opacity = 0.45 + 0.5 * pulse;
    onbRing.visible = true;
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
    onDoubleTap: (sx, sy) => (deps.onDoubleTap ? deps.onDoubleTap(sx, sy) : false),
  });

  function setCamera(c) {
    if (!c || !Number.isFinite(c.x) || !Number.isFinite(c.y) || !Number.isFinite(c.zoom) || c.zoom <= 0) return;
    camera.position.set(c.x, c.y, 10); camera.zoom = c.zoom; camera.updateProjectionMatrix(); _dirtyRender = true;
  }
  function getCamera() { return { x: camera.position.x, y: camera.position.y, zoom: camera.zoom }; }

  // ── dot → live 3D globe (in-map dive) ────────────────────────────────────────────
  // GENERAL ZOOM RULE: past DIVE_START, EVERY visible planet's flat dot cross-fades into its LIVE 3D globe
  // (grown by zoom), fully opaque by DIVE_FADE and fully grown by DIVE_FULL. One shared globe viewer is
  // re-skinned per planet (planet-viewer.renderPlanetParamsAt) and drawn into that planet's scissor rect,
  // right after the galaxy in the same frame — real 3D on the map, no billboards. Planets just outside the
  // viewport are preloaded (deps.diveParams triggers the prefetch) so they're ready when they scroll in.
  // NOTE: this renders the full globe scene once PER visible planet, so it scales with how many are in view.
  const _diveCand = [];   // reused per frame: on-screen globe candidates { sx, sy, params, idx, fade }
  let _diveState = null;   // { side, alpha } carried from prep → draw within a frame
  const FADE_BAND = 0.35;  // band over which a globe cross-fades in once neighbours separate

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
    const alpha = clamp01(p / DIVE_FADE);
    const side = NODE_PX + (Math.min(W, H) * DIVE_MAX_FRAC - NODE_PX) * Math.pow(p, 1.3);
    const z = camera.zoom, px = camera.position.x, py = camera.position.y;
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
      _diveCand.push({ sx, sy, params, idx, fade: 0 });
    });
    // Cap to the globes nearest the viewport centre: each survivor is a full sphere render and the
    // cross-fade below is O(cand²), so an unbounded candidate set (hundreds at wide-but-past-DIVE_WARM
    // zoom) stuttered. The nearest MAX_GLOBES are the ones the player is actually looking at; the rest
    // keep their dots (aFade defaulted to 1 above, untouched here).
    if (_diveCand.length > MAX_GLOBES) {
      const mx = W / 2, my = H / 2;
      _diveCand.sort((a, b) => ((a.sx - mx) ** 2 + (a.sy - my) ** 2) - ((b.sx - mx) ** 2 + (b.sy - my) ** 2));
      _diveCand.length = MAX_GLOBES;
    }
    // Cross-fade each globe in only once it won't touch a neighbour (centre gap > diameter), over FADE_BAND;
    // the matching dot does the opposite (aFade = 1 - globe fade).
    for (const g of _diveCand) {
      let dmin2 = Infinity;
      for (const o of _diveCand) {
        if (o === g) continue;
        const dx = o.sx - g.sx, dy = o.sy - g.sy, d2 = dx * dx + dy * dy;
        if (d2 < dmin2) dmin2 = d2;
      }
      const sep = Math.sqrt(dmin2) / side - 1.0;            // 0 at touching, grows as they separate
      g.fade = sep <= 0 ? 0 : sep >= FADE_BAND ? 1 : sep / FADE_BAND;
      if (aFade) aFade.array[g.idx] = 1 - g.fade;           // dot fades out as the globe fades in
    }
    if (aFade) aFade.needsUpdate = true;
    _diveState = { side, alpha };
  }

  // Phase 2 (AFTER the scene render): draw each globe into its scissor rect with the cross-fade alpha.
  function drawDiveGlobes() {
    if (!_diveState) return;
    const { side, alpha } = _diveState;
    for (const g of _diveCand) {
      if (g.fade <= 0) continue;
      renderPlanetParamsAt({ left: g.sx - side / 2, top: g.sy - side / 2, width: side, height: side }, g.params, alpha * g.fade);
    }
  }

  // Current on-map globe RADIUS in CSS px (half the drawn `side`), for hit-testing: while zoomed in the
  // globe is far bigger than the dot, so picking must grow with it. Matches updateDiveGlobes' `side`.
  function diveGlobeRadiusPx() {
    const p = clamp01((getScale() - DIVE_START) / (DIVE_FULL - DIVE_START));
    const side = NODE_PX + (Math.min(W, H) * DIVE_MAX_FRAC - NODE_PX) * Math.pow(p, 1.3);
    return side / 2;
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

  // Enable/disable gestures (the onboarding camera lock).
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

  // ── frame loop hook (host drives requestAnimationFrame) ──────────────────────
  // Split into tick (cheap, every rAF) + render (heavy, gated by the host's P1 governor). tick advances
  // the camera (anim/inertia) and the frustum sync, then returns a "need" level: 2 = full-rate (camera
  // moving, a ship travelling, labels still fading, or geometry just changed), 1 = ambient (ships present
  // → orbit, or globes visible → spin; fine at ~30fps), 0 = nothing animating (skip rendering entirely).
  function tick(dt) {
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
    if (need < 2 && st) {
      const own = st.ship;
      const traveling = (own && own.arrival_epoch_seconds > 0)
        || (st.visibleShips || []).some(m => m.arrival_epoch_seconds > 0 && m.next_hop_node_id != null);
      if (traveling) need = 2;
    }
    if (need < 1) {
      const shipsPresent = !!(st && (st.ship || (st.visibleShips && st.visibleShips.length)));
      if (shipsPresent || getScale() >= DIVE_WARM) need = 1;   // ambient: ship orbit / globe spin
    }
    return need;
  }

  function render(dt) {
    const r = _rect();
    updateShips();
    updateLabels(dt || 0);                       // updates the overlay label sprites (+ sets _labelsFading)
    updateSelRing();                             // updates the overlay selection ring
    updateOnbMarker();                           // updates the overlay onboarding marker
    prepDiveGlobes();                            // globe cross-fades + per-dot opacity (before the dots draw)
    // Wide-zoom edge LOD (render-only now that the whole graph is local): below this scale the connection
    // lines are an unreadable criss-cross, so just hide them — no rebuild, the geometry stays resident.
    const showEdges = getScale() >= EDGE_DRAW_MIN_SCALE;
    if (edgesOwned) edgesOwned.visible = showEdges;
    if (edgesFaint) edgesFaint.visible = showEdges;
    if (!setViewportRect(r)) return;             // map area off-screen — retry next render (keep _dirtyRender)
    _dirtyRender = false;
    renderer.autoClear = false;
    renderer.setClearColor(0x000000, 0);         // galaxy stays transparent (the planet view sets it opaque)
    renderer.clear(true, true, true);            // clear just this scissor box
    renderer.render(scene, camera);              // graph (nodes / edges / ships / route) — dots faded per globe
    drawDiveGlobes();                            // live 3D globes, scissored per planet (on top of graph)
    setViewportRect(r);                          // reset the full scissor for the overlay pass
    renderer.render(overlayScene, camera);       // labels + selection ring + marker, on top of globes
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
    controls.dispose();
    [nodePoints, edgesOwned, edgesFaint, pathLine, shipMesh, routeLine, shipSelRing, selRing, onbRing].forEach(o => {
      if (!o) return; scene.remove(o); overlayScene.remove(o); o.geometry?.dispose?.(); o.material?.dispose?.();
    });
    for (const s of labels.values()) { overlayScene.remove(s.spr); s.spr.material.dispose(); }
    labels.clear();
    for (const e of _texCache.values()) e.tex.dispose();
    _texCache.clear();
    dotTex.dispose();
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
