'use strict';

/* Three.js galaxy scene — the imperative rendering island that replaces the Leaflet map.
 *
 * Step 2a builds the STATIC graph (edges, planets, other nodes, selection, shortest path) on an
 * orthographic camera with the custom pan/zoom/inertia controller. Ships (Step 2b) and HTML-overlay
 * labels (Step 3) layer on top of the same scene/camera.
 *
 * Shape: `createGalaxyScene(canvas, deps)` returns a handle with `redraw()`, `frame(dt)`, `fit()`,
 * `setCamera/getCamera`, `screenToWorld/projectWorld`, `getScale()` and `destroy()`. It owns the
 * renderer/scene/camera/controls; the host (test harness now, app-map.js at cutover) feeds data and
 * receives picks via deps — no app imports here, so it stays portable and Vue-ready.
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
import { createGalaxyControls } from './galaxy-controls.js';
import { getRenderer, getCanvas, stageSize, setViewportRect, clearStage } from './webgl-stage.js';

// Scale tiers ported from app-map.js (S.mapScale gating). getScale() returns zoom / fitZoom, the
// same "1.0 == whole-galaxy fit" mirror the old code used, so these thresholds carry over unchanged.
const NODE_PX = 7;               // dot diameter in CSS px — uniform, soft-edged (the spike's look)
const EDGE_FAINT = 0.08;         // unowned / cross-owner edges (faint base)
const EDGE_OWNED = 0.45;         // both endpoints same owner — owner-coloured "territory" arcs
const ORBIT_RADIUS_PX = 11;      // ship orbit offset from a node centre (px)
const SHIP_HIT_PX = 22;          // tap radius for ship markers (px)
const NAME_SCALE = 6;            // show ALL names at/after this scale (old MAP_NAME_MIN_SCALE)
const OWNED_SCALE = 1.3;         // show owned/capital/ship-here planet names at/after this scale
const DIVE_START = 18;           // selected-planet scale where the 3D dive starts fading in
const DIVE_FULL = 42;            // scale where the planet view is fully shown

function createGalaxyScene(deps) {
  const playerColor = deps.playerColor;
  const gaiaColor = deps.gaiaColor || '#ffffff';

  // Shared WebGL stage: one renderer/canvas behind the UI. The galaxy renders into the map area's rect
  // (deps.getRect) via scissor; gestures attach to deps.inputEl (a transparent overlay div over the
  // same rect). No own renderer/canvas — the stage owns the single persistent context.
  const renderer = getRenderer();
  const canvas = getCanvas();
  const inputEl = deps.inputEl || canvas;
  const DPR = Math.min(window.devicePixelRatio || 1, 2);
  const _rect = () => (deps.getRect ? deps.getRect() : (() => { const s = stageSize(); return { left: 0, top: 0, width: s.W, height: s.H }; })());

  const scene = new THREE.Scene();
  let W = Math.max(1, _rect().width), H = Math.max(1, _rect().height);
  const camera = new THREE.OrthographicCamera(-W / 2, W / 2, H / 2, -H / 2, -1000, 1000);
  camera.position.z = 10;
  let fitZoom = 1;
  let _diveProgress = 0, _divePlanet = null;   // galaxy → planet "dive" state (host renders the planet)

  // Screen-space starfield (replaces the old 2D #map-starfield canvas): faint fixed dots drawn behind
  // the graph, in NDC so they fill the viewport regardless of the map area's size. Built once.
  const starCam = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);
  const starScene = (() => {
    const sc = new THREE.Scene();
    const N = 160, pos = new Float32Array(N * 3);
    let seed = 1; const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    for (let i = 0; i < N; i++) { pos[i * 3] = rnd() * 2 - 1; pos[i * 3 + 1] = rnd() * 2 - 1; pos[i * 3 + 2] = 0; }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    sc.add(new THREE.Points(g, new THREE.PointsMaterial({
      size: 1.6 * DPR, sizeAttenuation: false, color: new THREE.Color(deps.starColor || '#7aaabb'),
      transparent: true, opacity: 0.22, depthTest: false,
    })));
    return sc;
  })();

  // Soft round dot texture (antialiased disc) — gives the spike's softer dots vs a hard shader cutoff.
  const dotTex = (() => {
    const s = 64, cv = document.createElement('canvas'); cv.width = cv.height = s;
    const g = cv.getContext('2d'); g.beginPath(); g.arc(s / 2, s / 2, s / 2 - 2, 0, Math.PI * 2); g.fillStyle = '#fff'; g.fill();
    const t = new THREE.CanvasTexture(cv); t.needsUpdate = true; return t;
  })();

  // HTML overlay label layer (the Vue-ready text layer): pooled absolutely-positioned divs over the
  // canvas, repositioned each frame via projectWorld for culled + zoom-gated nodes/ships/clusters.
  const labelLayer = deps.labelContainer || document.createElement('div');
  if (!deps.labelContainer) {
    labelLayer.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;overflow:hidden;pointer-events:none;z-index:3;';
    (inputEl.parentElement || document.body).appendChild(labelLayer);
  }
  const _ownsLabelLayer = !deps.labelContainer;
  const labelPool = [];

  // ── geometry holders ────────────────────────────────────────────────────────
  let nodePoints = null;           // Points: planets + other nodes
  let nodeIndex = [];              // parallel to point order: {id, x, y, kind, ownerId, selectable}
  let edgesOwned = null, edgesFaint = null;   // two LineSegments
  let pathLine = null;             // selected ship/route path
  const selRing = makeRing(0x00b4d8);         // selection ring (recoloured per use)
  selRing.visible = false;
  scene.add(selRing);

  function makeRing(color) {
    const g = new THREE.RingGeometry(0.82, 1.0, 32);
    const m = new THREE.MeshBasicMaterial({ color, transparent: true, side: THREE.DoubleSide, depthTest: false });
    const mesh = new THREE.Mesh(g, m);
    mesh.renderOrder = 10;
    return mesh;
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

  const routeLine = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineDashedMaterial({
    color: new THREE.Color('#00b4d8'), transparent: true, opacity: 0.6, dashSize: 1, gapSize: 1, depthTest: false }));
  routeLine.visible = false; routeLine.frustumCulled = false; routeLine.renderOrder = 3;
  scene.add(routeLine);

  const shipSelRing = makeRing(0x00b4d8); shipSelRing.visible = false; shipSelRing.renderOrder = 21; scene.add(shipSelRing);

  let shipHits = [], clusterHits = [];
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
    routeLine.geometry.dispose();
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    routeLine.geometry = g;
    routeLine.computeLineDistances();
    routeLine.material.dashSize = 4 / camera.zoom;   // keep dashes ~px-constant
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
    const clusterMin = deps.clusterMin || 4;
    const radius = ORBIT_RADIUS_PX / camera.zoom;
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
      const sp = ship.serverPath;
      const nextId = (sp && sp[sp.indexOf(ship.current_node_id) + 1] != null) ? sp[sp.indexOf(ship.current_node_id) + 1] : ship.next_hop_node_id;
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

  // ── HTML overlay labels (names + cluster counts), zoom-gated like the old map ─
  function labelAt(i) {
    if (!labelPool[i]) {
      const d = document.createElement('div');
      d.style.cssText = 'position:absolute;white-space:nowrap;pointer-events:none;font-family:Consolas,"Lucida Console",Monaco,monospace;line-height:1;';
      labelLayer.appendChild(d);
      labelPool[i] = d;
    }
    return labelPool[i];
  }

  function emitLabel(i, text, x, y, color, weight, fontPx, badge) {
    const d = labelAt(i);
    d.textContent = text;
    d.style.color = color;
    d.style.fontWeight = weight || 'normal';
    d.style.fontSize = fontPx + 'px';
    d.style.left = x + 'px';
    d.style.top = y + 'px';
    d.style.transform = badge ? 'translate(-50%,-50%)' : 'translate(-50%,0)';
    d.style.background = badge ? 'rgba(3,8,10,.92)' : 'transparent';
    d.style.border = badge ? '1px solid rgba(0,180,216,.72)' : '0';
    d.style.padding = badge ? '1px 5px' : '0';
    d.style.borderRadius = badge ? '4px' : '0';
    d.style.display = '';
    return i + 1;
  }

  function updateLabels() {
    const st = deps.getState(); if (!st) { hideLabelsFrom(0); return; }
    const scale = getScale();
    const selId = selectedNodeId(st.selected);
    const showAll = scale >= NAME_SCALE;
    let li = 0;

    // Node names: selected always; everything at NAME_SCALE; owned/capital/ship-here planets at OWNED_SCALE.
    for (const ni of nodeIndex) {
      if (!ni) continue;
      const selected = ni.id === selId;
      let show = selected || showAll;
      if (!show && ni.kind === 'planet' && scale >= OWNED_SCALE)
        show = ni.ownerId > 0 || ni.ref.is_capital || shipNodeIds.has(ni.id);
      if (!show) continue;
      const p = projectWorld(ni.x, ni.y);
      if (p.x < -60 || p.y < -20 || p.x > W + 60 || p.y > H + 30) continue;   // viewport cull
      const name = ni.ref.name || (ni.kind === 'node' ? (ni.ref.type || `node ${ni.id}`) : `#${ni.id}`);
      li = emitLabel(li, name, p.x, p.y + 7, selected ? '#d0eaf8' : '#7aaabb', selected ? 'bold' : '', selected ? 10 : 9);
    }

    // Ship names: own + human-owned always; NPC (negative owner) only at NAME_SCALE.
    for (const h of shipHits) {
      const m = h.ship; if (!m || !m.name) continue;
      const human = h.kind === 'own' || !(m.owner_id != null && m.owner_id < 0);
      if (!human && !showAll) continue;
      const color = h.kind === 'own' ? (deps.ownColor ? deps.ownColor() : '#00b4d8')
        : (m.tier === 'intel' && m.owner_id != null ? playerColor(m.owner_id) : '#7aaabb');
      li = emitLabel(li, m.name, h.x, h.y + 11, color, '', 9);
    }

    // Cluster "🚀×N" badges.
    for (const c of clusterHits) li = emitLabel(li, `🚀×${c.ships.length}`, c.x, c.y, '#d0eaf8', 'bold', 10, true);

    hideLabelsFrom(li);
  }

  function hideLabelsFrom(i) { for (let k = i; k < labelPool.length; k++) labelPool[k].style.display = 'none'; }

  // ── build / rebuild the static graph from state ──────────────────────────────
  function redraw() {
    const st = deps.getState();
    if (!st) return;
    buildNodes(st);
    buildEdges(st);
    buildPath(st);
    updateSelection(st);
  }

  function buildNodes(st) {
    const planets = st.planets || [];
    const others = st.otherNodes || [];
    const n = planets.length + others.length;
    const pos = new Float32Array(n * 3);
    const colr = new Float32Array(n * 3);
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

    if (nodePoints) { scene.remove(nodePoints); nodePoints.geometry.dispose(); nodePoints.material.dispose(); }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos.subarray(0, i * 3), 3));
    g.setAttribute('color', new THREE.BufferAttribute(colr.subarray(0, i * 3), 3));
    nodePoints = new THREE.Points(g, new THREE.PointsMaterial({
      size: NODE_PX * DPR, sizeAttenuation: false, map: dotTex, vertexColors: true,
      transparent: true, alphaTest: 0.5, depthTest: false,
    }));
    nodePoints.renderOrder = 5;
    scene.add(nodePoints);
  }

  function buildEdges(st) {
    const edges = st.edges || [];
    const nc = st.nodeCoords, owner = st.ownerMap || {};
    const ownedPos = [], faintPos = [], ownedCol = [];
    for (const e of edges) {
      const a = e.a_id ?? e.a, b = e.b_id ?? e.b;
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
    if (prev) { scene.remove(prev); prev.geometry.dispose(); prev.material.dispose(); }
    if (!posArr.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(posArr, 3));
    const matOpts = { transparent: true, opacity, depthTest: false };
    if (colArr) { g.setAttribute('color', new THREE.Float32BufferAttribute(colArr, 3)); matOpts.vertexColors = true; }
    else matOpts.color = color;
    const lines = new THREE.LineSegments(g, new THREE.LineBasicMaterial(matOpts));
    lines.renderOrder = 1;
    scene.add(lines);
    return lines;
  }

  function buildPath(st) {
    if (pathLine) { scene.remove(pathLine); pathLine.geometry.dispose(); pathLine.material.dispose(); pathLine = null; }
    const path = st.path || [];
    if (path.length < 2) return;
    const pts = [];
    for (const id of path) { const c = st.nodeCoords[id]; if (c) pts.push(c.x, c.y, 0); }
    if (pts.length < 6) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const routeHex = deps.routeColor ? deps.routeColor() : '#00b4d8';
    pathLine = new THREE.Line(g, new THREE.LineBasicMaterial({ color: new THREE.Color(routeHex), transparent: true, opacity: 0.85, depthTest: false }));
    pathLine.renderOrder = 2;
    scene.add(pathLine);
  }

  function updateSelection(st) {
    const selId = selectedNodeId(st.selected);
    const hit = selId != null ? nodeIndex.find(n => n && n.id === selId) : null;
    if (!hit) { selRing.visible = false; return; }
    selRing.position.set(hit.x, hit.y, 1);
    const routeHex = deps.routeColor ? deps.routeColor() : '#00b4d8';
    selRing.material.color.set(routeHex);
    selRing.visible = true;
    sizeSelRing();
  }

  function selectedNodeId(sel) {
    if (!sel || sel.__shipKind) return null;
    return sel.node_id ?? sel.id ?? null;
  }

  // Keep the selection ring ~11 px regardless of zoom (the Points are already pixel-constant).
  function sizeSelRing() {
    if (!selRing.visible) return;
    const px = 11 / camera.zoom;
    selRing.scale.set(px, px, 1);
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
    minZoom: 1e-3, maxZoom: 1e4,
    onChange: () => { sizeSelRing(); deps.onCameraChange && deps.onCameraChange(); },
    onTap: (sx, sy) => deps.onPick && deps.onPick(sx, sy),
  });

  function setCamera(c) { if (!c) return; camera.position.set(c.x, c.y, 10); camera.zoom = c.zoom; camera.updateProjectionMatrix(); sizeSelRing(); }
  function getCamera() { return { x: camera.position.x, y: camera.position.y, zoom: camera.zoom }; }

  // ── galaxy → planet "dive" ───────────────────────────────────────────────────
  // The scene stays decoupled: it computes how far the camera has "dived" into the selected planet
  // (0 = galaxy, 1 = planet) and emits onDive(planet, progress). The host cross-fades the 3D planet
  // (planet-viewer.js) over the galaxy. Re-emitted only when it changes.
  function updateDive() {
    const st = deps.getState();
    const sel = st && st.selected;
    const planet = (sel && !sel.__shipKind && sel.node_id != null) ? sel : null;
    const progress = planet ? clamp01((getScale() - DIVE_START) / (DIVE_FULL - DIVE_START)) : 0;
    if (progress === _diveProgress && planet === _divePlanet) return;
    _diveProgress = progress; _divePlanet = planet;
    if (deps.onDive) deps.onDive(progress > 0 ? planet : null, progress);
  }

  // Centre the camera on a world point at fitZoom * scale (1 == whole-galaxy fit). Used for the
  // app's ship/tutorial framing and camera save/restore.
  function setView(cx, cy, scale) {
    camera.position.set(cx, cy, 10);
    camera.zoom = fitZoom * Math.max(1e-6, scale);
    camera.updateProjectionMatrix();
  }

  // Enable/disable gestures (the onboarding camera lock).
  function setInteractive(b) { if (b) controls.enable(); else controls.disable(); }

  // Centre the camera on the selected node at fitZoom * scaleMul (used to trigger/animate the dive).
  function focusSelected(scaleMul) {
    const st = deps.getState();
    const selId = selectedNodeId(st && st.selected);
    const ni = selId != null ? nodeIndex.find(n => n && n.id === selId) : null;
    if (!ni) return false;
    camera.position.set(ni.x, ni.y, 10);
    camera.zoom = fitZoom * scaleMul;
    camera.updateProjectionMatrix();
    return true;
  }

  // ── frame loop hook (host drives requestAnimationFrame) ──────────────────────
  function frame(dt) {
    // Keep the camera frustum synced to the live map-area rect (handles panel/resize without waiting
    // for a resize event), so projectWorld and the scissor render stay aligned.
    const r = _rect();
    if (r.width > 0 && (Math.abs(r.width - W) > 0.5 || Math.abs(r.height - H) > 0.5)) {
      W = r.width; H = r.height;
      camera.left = -W / 2; camera.right = W / 2; camera.top = H / 2; camera.bottom = -H / 2;
      camera.updateProjectionMatrix();
    }
    controls.update(dt || 0);
    updateShips();
    updateLabels();
    updateDive();
    if (!setViewportRect(r)) return;            // map area off-screen — skip this frame
    renderer.autoClear = false;
    renderer.setClearColor(0x000000, 0);        // galaxy stays transparent (the planet view sets it opaque)
    renderer.clear(true, true, true);           // clear just this scissor box
    renderer.render(starScene, starCam);        // screen-space stars behind the graph
    renderer.render(scene, camera);
  }

  function resize() {
    const r = _rect(); W = Math.max(1, r.width); H = Math.max(1, r.height);
    camera.left = -W / 2; camera.right = W / 2; camera.top = H / 2; camera.bottom = -H / 2;
    camera.updateProjectionMatrix();
  }

  function destroy() {
    controls.dispose();
    [nodePoints, edgesOwned, edgesFaint, pathLine, selRing, shipMesh, routeLine, shipSelRing].forEach(o => {
      if (!o) return; scene.remove(o); o.geometry?.dispose?.(); o.material?.dispose?.();
    });
    starScene.traverse(o => { o.geometry?.dispose?.(); o.material?.dispose?.(); });
    dotTex.dispose();
    if (_ownsLabelLayer) labelLayer.remove(); else labelLayer.replaceChildren();
    clearStage();   // the renderer is shared (owned by webgl-stage); just clear the galaxy's last frame
  }

  resize();
  return {
    redraw, frame, fit, resize, destroy, setCamera, getCamera, getScale, projectWorld,
    screenToWorld: controls.screenToWorld,
    focusSelected, setView, setInteractive,
    get nodeIndex() { return nodeIndex; },
    getShipHits() { return shipHits; },
    getClusterHits() { return clusterHits; },
  };
}

export { createGalaxyScene };
