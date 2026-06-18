'use strict';

/* Procedural modular SHIP viewer — a "paperdoll" of the player's ship that shows the installed modules,
 * rendered on the shared persistent WebGL stage (webgl-stage.js) into a DOM slot's rect via scissor, the
 * SAME pattern as planet-viewer.js (loose stage cluster, not bundled).
 *
 * Everything is procedural (boxes/cylinders/cones), in the spirit of the rest of the GL layer (the map
 * ships are arrowheads, the planets are shader-built) — no asset pipeline, no glTF loader. A base HULL
 * carries one named SOCKET (an Object3D anchor) per ship module slot; each installed module attaches a
 * small distinctive mesh to its socket. The look of each module is driven by its data (bonus → size +
 * glow; exceptional → brighter; powered/overvolt → emissive), echoing the planet's data-driven grading.
 *
 * Public API (window.*), mirroring planet-viewer:
 *   initShipViewer(slotEl, loadout, opts)  — mount/replace; loadout = { slot: {present, bonus, exceptional,
 *                                            powered, overvolt} } for the 8 slots.
 *   updateShipViewer(loadout)              — re-skin sockets from a new loadout (no rebuild of the hull).
 *   destroyShipViewer()                    — tear down + dispose.
 *   pauseShipViewer() / resumeShipViewer() — toggle the stage view on/off.
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { getRenderer, registerView, setViewActive, setViewportRect } from './webgl-stage.js';

// Hull palette (cool gunmetal with red squadron accents and dark canopy glass) — detail viewer only; the
// map uses one flat per-owner colour over the shared geometry.
const COL_HULL = 0x8d99a8, COL_HULL_DARK = 0x596473, COL_PANEL = 0x4d5663, COL_RED = 0xc1413a, COL_GLASS = 0x0d181e;

// Part placement, SHARED by the merged geometry, the detail accents and the module sockets, so modules
// land exactly on the hull features (cannons on the wingtips, thrusters in the nacelles, …).
const NAC = [[0.33, 0], [-0.33, 0]];                                       // nacelle [x, y] (one per wing)
const NAC_Z = -0.95, NAC_LEN = 1.1, NAC_REAR = NAC_Z - NAC_LEN / 2;        // rear face z
const SIDES = [1, -1];   // +1 = right wing, -1 = left wing
// Gull wing: a flat inner segment + an UP-bent outer segment (silhouette "\--/", not a straight "—").
const WING = { rootX: 0.25, z: -0.8, sweep: 0.16, innerSpan: 1.0, outerSpan: 0.95, chord: 0.6, dihedral: 0.5 };
const CANNON_Z = -0.3, CANNON_LEN = 1.9, CANNON_TIP_Z = CANNON_Z + CANNON_LEN / 2;   // muzzle z

// translate * rotate(euler XYZ).
function place(x, y, z, rx = 0, ry = 0, rz = 0) {
  return new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz)).setPosition(x, y, z);
}
// Transforms for one wing side (sgn = +1 right, -1 left): the flat inner panel, the up-bent outer panel
// (hinged at the inner's end), and the world-space outer tip (for the wingtip cannon/muzzle). The wing is
// swept back about Y; the outer segment is rotated up about Z at the hinge so the tip rises → "\--/".
function wingGeom(sgn) {
  const base = place(sgn * WING.rootX, 0, WING.z, 0, sgn * WING.sweep, 0);
  const inner = base.clone().multiply(new THREE.Matrix4().makeTranslation(sgn * WING.innerSpan / 2, 0, 0));
  const hinge = base.clone().multiply(new THREE.Matrix4().makeTranslation(sgn * WING.innerSpan, 0, 0));
  hinge.multiply(new THREE.Matrix4().makeRotationZ(sgn * WING.dihedral));
  const outer = hinge.clone().multiply(new THREE.Matrix4().makeTranslation(sgn * WING.outerSpan / 2, 0, 0));
  const t = new THREE.Vector3(sgn * WING.outerSpan / 2, 0, 0).applyMatrix4(outer);
  return { inner, outer, tip: [t.x, t.y, t.z] };
}

// Concatenate baked (non-indexed) primitive geometries into one position+normal BufferGeometry.
function mergeToGeometry(parts) {
  let n = 0; for (const p of parts) n += p.attributes.position.count;
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3);
  let o = 0;
  for (const p of parts) {
    pos.set(p.attributes.position.array, o * 3);
    nor.set(p.attributes.normal.array, o * 3);
    o += p.attributes.position.count;
    p.dispose();
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  return g;
}

// The two wing bands (one per side, on the up-bent outer panel near the tip) — the OWNER-COLOURED accent.
// Shared geometry/placement so the detail stripes and the map's per-owner band markers match exactly.
function bandMatrix(sgn) {
  return wingGeom(sgn).outer.clone().multiply(new THREE.Matrix4().makeTranslation(sgn * 0.2, 0.045, 0));
}
function bandGeo() { return new THREE.BoxGeometry(0.5, 0.055, WING.chord * 0.85); }

// Merged geometry of just the two wing bands, for the galaxy map (one instanced mesh tinted per owner).
export function buildBandsGeometry() {
  return mergeToGeometry(SIDES.map((sgn) => { const g = bandGeo(); g.applyMatrix4(bandMatrix(sgn)); return g.toNonIndexed(); }));
}

// The hull lies along +Z (nose forward). Each module is a small system built INTO a hull feature so it
// reads as one piece: structural greys match the hull, only emissive accents carry the slot colour.
const SLOTS = {
  weapon:    { pos: [0, 0, 0],        color: 0xff5a47 },   // muzzle emitters on the wingtip cannons
  shields:   { pos: [0, 0, 0.2],      color: 0x5fd0c4 },   // hull shimmer (no socket mesh)
  engine:    { pos: [0, 0, 0],        color: 0x49b0ff },   // thruster glows in the nacelles
  sensors:   { pos: [0, 0.30, -0.05], color: 0xc9b3ff },   // dish on a mast behind the cockpit
  terraform: { pos: [0, -0.24, 0.7],  color: 0x57d6b0 },   // underslung projector pod
  generator: { pos: [0, 0.2, -0.45],  color: 0x9be870 },   // dorsal reactor vent
  battery:   { pos: [0, 0.17, -1.05], color: 0xffce5e },   // spine cells at the tail
  cloaking:  { pos: [0, 0, -0.2],     color: 0x9fd8ff },   // flank panels both sides
};

// Camera pulled back enough that the whole ship (wingspan + nose) stays inside the circular slot at every
// rotation angle, so the level ring frames it cleanly without clipping.
const CFG = { camPos: [5.4, 2.8, 5.9], autoRotateSpeed: 0.7 };

let _viewer = null;
let _registered = false;

// ── procedural geometry ─────────────────────────────────────────────────────────
function hullMaterial() { return new THREE.MeshStandardMaterial({ color: COL_HULL, metalness: 0.62, roughness: 0.42 }); }
// Structural grey for module bodies — matches the hull so modules read as built-in, not bolted-on.
function bodyMat() { return new THREE.MeshStandardMaterial({ color: COL_HULL_DARK, metalness: 0.7, roughness: 0.36 }); }
// Emissive accent in the slot colour (near-black body so it reads as a lit lamp/panel); brighter when powered.
function accentMat(base, info) {
  const on = info.powered || info.overvolt;
  return new THREE.MeshStandardMaterial({
    color: new THREE.Color(base).multiplyScalar(0.3), emissive: new THREE.Color(base),
    emissiveIntensity: (on ? 1.1 : 0.16) + (info.overvolt ? 0.7 : 0) + (info.exceptional ? 0.4 : 0),
    metalness: 0.3, roughness: 0.5,
  });
}

// One merged, index-free hull geometry: a slender fuselage with a pointed nose and cockpit canopy, twin
// rear engine nacelles, a straight horizontal wing pair (a "—", deliberately not an X), and a wingtip
// cannon on each. Nose along +Z, deck +Y. Shared by the detail viewer (one lit Mesh + module sockets) AND the
// galaxy map (instanced lit markers) so both render the SAME model. No BufferGeometryUtils dependency —
// each primitive is baked to its place and the position/normal arrays are concatenated.
export function buildHullGeometry() {
  const parts = [];
  const add = (geo, m) => { geo.applyMatrix4(m); parts.push(geo.toNonIndexed()); };

  // ── fuselage (nose +Z) ──
  add(new THREE.BoxGeometry(0.34, 0.30, 2.6), place(0, 0, 0.1));                 // main body
  add(new THREE.ConeGeometry(0.20, 1.3, 6), place(0, 0, 1.95, Math.PI / 2));    // pointed nose
  add(new THREE.BoxGeometry(0.26, 0.22, 0.55), place(0, 0.20, 0.55));           // cockpit canopy
  add(new THREE.BoxGeometry(0.20, 0.18, 0.30), place(0, 0.26, 0.05));           // astromech socket

  // ── engine nacelles at the wing roots (rear), axis Y → Z ──
  for (const [nx, ny] of NAC)
    add(new THREE.CylinderGeometry(0.15, 0.13, NAC_LEN, 8), place(nx, ny, NAC_Z, Math.PI / 2));

  // ── gull wings (flat inner + up-bent outer) + a wingtip laser cannon each ──
  for (const sgn of SIDES) {
    const w = wingGeom(sgn);
    add(new THREE.BoxGeometry(WING.innerSpan, 0.05, WING.chord), w.inner);
    add(new THREE.BoxGeometry(WING.outerSpan, 0.05, WING.chord * 0.85), w.outer);
    add(new THREE.CylinderGeometry(0.045, 0.045, CANNON_LEN, 5), place(w.tip[0], w.tip[1], CANNON_Z, Math.PI / 2));
  }

  return mergeToGeometry(parts);
}

// Detail-view hull: the shared geometry as one lit Mesh (kept as children[0] for the shield shimmer), plus
// cosmetic accents — red stripes on the wings and dark canopy glass — for a richer look. The map keeps the
// bare instanced geometry, so these are detail-only.
function buildHull(ownerColor) {
  const g = new THREE.Group();
  g.add(new THREE.Mesh(buildHullGeometry(), hullMaterial()));

  // Wing bands carry the OWNER colour (the squadron/identity accent), not a fixed red.
  const bandMat = new THREE.MeshStandardMaterial({ color: new THREE.Color(ownerColor || COL_RED), metalness: 0.3, roughness: 0.55 });
  for (const sgn of SIDES) {
    const band = new THREE.Mesh(bandGeo(), bandMat);
    band.applyMatrix4(bandMatrix(sgn));
    g.add(band);
  }

  const glass = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.16, 0.5),
    new THREE.MeshStandardMaterial({ color: COL_GLASS, metalness: 0.1, roughness: 0.15, transparent: true, opacity: 0.85 }));
  glass.position.set(0, 0.30, 0.6);
  g.add(glass);
  return g;
}

// Shield effect: instead of a shell around the ship, the shields make the HULL ITSELF shimmer — a fresnel
// rim sheen in the shield colour that twinkles over time, injected straight into the hull's standard
// material. Driven per frame by uShieldAmt/uShieldTime (amt 0 = no shields, no effect).
const SHIELD_CHUNK = `#include <emissivemap_fragment>
  {
    vec3 _sv = normalize(vViewPosition);
    float _fres = pow(1.0 - max(dot(normalize(normal), _sv), 0.0), 2.5);
    float _tw = 0.55 + 0.45 * sin(uShieldTime * 5.0 + (vViewPosition.x + vViewPosition.y) * 3.5);
    totalEmissiveRadiance += uShieldColor * (_fres * uShieldAmt * _tw);
  }`;
function shieldShimmerMaterial(material) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uShieldTime = { value: 0 };
    shader.uniforms.uShieldColor = { value: new THREE.Color(SLOTS.shields.color) };
    shader.uniforms.uShieldAmt = { value: 0 };
    shader.fragmentShader = 'uniform float uShieldTime;\nuniform vec3 uShieldColor;\nuniform float uShieldAmt;\n'
      + shader.fragmentShader.replace('#include <emissivemap_fragment>', SHIELD_CHUNK);
    material.userData.shader = shader;
  };
}

// Build a module as a small SYSTEM mounted onto its hull feature: structural greys (bodyMat) that match
// the hull + emissive accents (accentMat) in the slot colour, so it reads as one piece with the ship.
// weapon/engine are positioned in absolute hull space (socket at origin); the rest are local to the socket.
function buildModuleMesh(slot, base, info) {
  const body = bodyMat();
  const acc = accentMat(base, info);
  const g = new THREE.Group();
  const tubeZ = (r1, r2, len, seg, m) => { const x = new THREE.Mesh(new THREE.CylinderGeometry(r1, r2, len, seg), m); x.rotation.x = Math.PI / 2; return x; };

  switch (slot) {
    case 'weapon':            // glowing muzzle assembly on each wingtip cannon
      for (const sgn of SIDES) {
        const [tx, ty] = wingGeom(sgn).tip;
        const collar = tubeZ(0.06, 0.06, 0.18, 8, body); collar.position.set(tx, ty, CANNON_TIP_Z - 0.05); g.add(collar);
        const muzzle = new THREE.Mesh(new THREE.SphereGeometry(0.055, 10, 8), acc); muzzle.position.set(tx, ty, CANNON_TIP_Z + 0.06); g.add(muzzle);
      }
      break;
    case 'engine':            // thruster ring + glowing core in each of the 4 nacelles
      for (const [nx, ny] of NAC) {
        const ring = tubeZ(0.165, 0.15, 0.16, 12, body); ring.position.set(nx, ny, NAC_REAR + 0.04); g.add(ring);
        const core = new THREE.Mesh(new THREE.SphereGeometry(0.11, 12, 10), acc); core.position.set(nx, ny, NAC_REAR - 0.01); g.add(core);
      }
      break;
    case 'sensors': {         // mast + dish + glowing eye behind the cockpit
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.2, 6), body); mast.position.y = 0.08; g.add(mast);
      const dish = new THREE.Mesh(new THREE.SphereGeometry(0.14, 16, 8, 0, Math.PI * 2, 0, Math.PI * 0.5), body); dish.position.y = 0.2; dish.rotation.x = -0.5; g.add(dish);
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.045, 8, 8), acc); eye.position.set(0, 0.22, 0.05); g.add(eye);
      break;
    }
    case 'terraform': {       // underslung projector pod with a glowing lens
      const pod = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.13, 0.22, 12), body); pod.position.y = -0.04; g.add(pod);
      const lens = new THREE.Mesh(new THREE.SphereGeometry(0.1, 12, 8), acc); lens.position.y = -0.18; g.add(lens);
      break;
    }
    case 'generator': {       // dorsal reactor vent with a glowing core strip
      const vent = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.09, 0.5), body); g.add(vent);
      const core = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.05, 0.42), acc); core.position.y = 0.05; g.add(core);
      break;
    }
    case 'battery':           // a row of spine cells with glowing tops
      for (let i = 0; i < 3; i++) {
        const cell = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.1, 0.13), body); cell.position.z = (i - 1) * 0.17; g.add(cell);
        const led = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.025, 0.09), acc); led.position.set(0, 0.06, (i - 1) * 0.17); g.add(led);
      }
      break;
    case 'cloaking':          // a flush panel on each flank with a glowing edge strip
      for (const s of [1, -1]) {
        const panel = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.18, 0.9), body); panel.position.x = 0.19 * s; g.add(panel);
        const strip = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.04, 0.72), acc); strip.position.x = 0.205 * s; g.add(strip);
      }
      break;
    default:
      g.add(new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 0.2), body));
  }
  return g;
}

// Skin one socket from the slot's loadout info: rebuild the module's integrated system (or, for shields,
// nothing — they shimmer the hull instead, handled in applyLoadout + the frame loop).
function skinSocket(socket, slot, info) {
  for (let i = socket.children.length - 1; i >= 0; i--) {
    const c = socket.children[i]; socket.remove(c);
    c.traverse?.((o) => { o.geometry?.dispose?.(); o.material?.dispose?.(); });
  }
  if (!info || !info.present || slot === 'shields') return;
  socket.add(buildModuleMesh(slot, SLOTS[slot].color, info));
}

function applyLoadout(v, loadout) {
  v.lastLoadout = loadout || {};
  for (const slot of Object.keys(SLOTS)) skinSocket(v.sockets[slot], slot, v.lastLoadout[slot]);
  // Shields → hull shimmer state (read per-frame by shipFrame); only when POWERED (unpowered = no shield,
  // so no shimmer). Brighter with overvolt/exceptional.
  const sh = v.lastLoadout.shields;
  v.shield = (sh && sh.present && (sh.powered || sh.overvolt))
    ? { on: true, color: new THREE.Color(SLOTS.shields.color), amt: 0.7 + (sh.overvolt ? 0.6 : 0) + (sh.exceptional ? 0.3 : 0) }
    : { on: false };
}

// ── frame (draw into the slot rect) ──────────────────────────────────────────────
function shipFrame() {
  const v = _viewer; if (!v) return;
  const br = v.slotEl.getBoundingClientRect();
  const left = br.left + v.slotEl.clientLeft, top = br.top + v.slotEl.clientTop;
  const width = v.slotEl.clientWidth, height = v.slotEl.clientHeight;
  const rect = { left, top, width, height, right: left + width, bottom: top + height };

  v.controls.update();
  // Drive the hull shield shimmer (set up via onBeforeCompile once the material has compiled).
  const sh = v.hullMat && v.hullMat.userData.shader;
  if (sh) {
    sh.uniforms.uShieldTime.value = performance.now() * 0.001;
    sh.uniforms.uShieldAmt.value = v.shield && v.shield.on ? v.shield.amt : 0;
    if (v.shield && v.shield.on) sh.uniforms.uShieldColor.value.copy(v.shield.color);
  }
  const asp = height > 0 ? width / height : 1;
  if (Math.abs(v.camera.aspect - asp) > 0.001) { v.camera.aspect = asp; v.camera.updateProjectionMatrix(); }
  if (!setViewportRect(rect)) return;
  // Transparent slot: clear colour (alpha 0) + depth inside the scissor box each frame so the rotating
  // ship doesn't smear and the panel shows through where the ship isn't drawn.
  v.renderer.setClearColor(0x000000, 0);
  v.renderer.clear(true, true, false);
  v.renderer.render(v.scene, v.camera);
}

// ── public API (window.*) ─────────────────────────────────────────────────────────
window.initShipViewer = function (slotEl, loadout = {}, opts = {}) {
  window.destroyShipViewer();
  const renderer = getRenderer();
  const scene = new THREE.Scene();

  scene.add(new THREE.AmbientLight(0x6677aa, 0.9));
  const key = new THREE.DirectionalLight(0xffffff, 1.15); key.position.set(4, 6, 5); scene.add(key);
  const fill = new THREE.DirectionalLight(0x335577, 0.5); fill.position.set(-4, -2, -3); scene.add(fill);

  const hull = buildHull(opts.ownerColor);
  const hullMat = hull.children[0].material;
  shieldShimmerMaterial(hullMat);     // inject the shield shimmer (inert until uShieldAmt > 0)
  scene.add(hull);
  const sockets = {};
  for (const slot of Object.keys(SLOTS)) {
    const anchor = new THREE.Object3D();
    anchor.position.fromArray(SLOTS[slot].pos);
    hull.add(anchor);
    sockets[slot] = anchor;
  }

  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 100);
  camera.position.fromArray(CFG.camPos);
  const controls = new OrbitControls(camera, slotEl);
  controls.enableDamping = true; controls.dampingFactor = 0.08;
  controls.enablePan = false; controls.enableZoom = false;
  controls.autoRotate = true; controls.autoRotateSpeed = CFG.autoRotateSpeed;
  controls.minPolarAngle = Math.PI * 0.15; controls.maxPolarAngle = Math.PI * 0.85;
  controls.target.set(0, 0, 0); controls.update();

  // ── tap-to-inspect: a still, quick tap (not a drag — OrbitControls owns drags) raycasts the module
  // meshes and reports the hit slot via opts.onPick, so the HUD opens that module's info modal. Only
  // installed modules have meshes, so a tap can only land on a present module.
  const _onPick = typeof opts.onPick === 'function' ? opts.onPick : null;
  const raycaster = new THREE.Raycaster();
  const _ndc = new THREE.Vector2();
  let _downX = 0, _downY = 0, _downT = 0;
  const _evtXY = (e) => { const t = e.changedTouches ? e.changedTouches[0] : e; return [t.clientX, t.clientY]; };
  const onDown = (e) => { const [x, y] = _evtXY(e); _downX = x; _downY = y; _downT = performance.now(); };
  const onUp = (e) => {
    if (!_onPick) return;
    const [x, y] = _evtXY(e);
    if (performance.now() - _downT > 500 || Math.hypot(x - _downX, y - _downY) > 6) return;   // a drag, not a tap
    const r = slotEl.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    _ndc.set(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1);
    raycaster.setFromCamera(_ndc, camera);
    const targets = [];
    for (const slot of Object.keys(sockets)) sockets[slot].traverse((o) => { if (o.isMesh) { o.userData._slot = slot; targets.push(o); } });
    const hit = raycaster.intersectObjects(targets, false)[0];
    if (hit) _onPick(hit.object.userData._slot);
  };
  slotEl.addEventListener('pointerdown', onDown);
  slotEl.addEventListener('pointerup', onUp);

  _viewer = { renderer, scene, camera, controls, slotEl, hull, hullMat, sockets, lastLoadout: {}, shield: { on: false }, onDown, onUp };
  applyLoadout(_viewer, loadout);

  if (!_registered) { registerView('ship', { frame: shipFrame }); _registered = true; }
  if (opts.activate !== false) setViewActive('ship', true);
};

window.updateShipViewer = function (loadout = {}) {
  const v = _viewer; if (!v) return;
  applyLoadout(v, loadout);
};

window.destroyShipViewer = function () {
  const v = _viewer; if (!v) return; _viewer = null;
  setViewActive('ship', false);
  if (v.onDown) v.slotEl.removeEventListener('pointerdown', v.onDown);
  if (v.onUp) v.slotEl.removeEventListener('pointerup', v.onUp);
  v.controls.dispose?.();
  v.scene.traverse((o) => { o.geometry?.dispose?.(); o.material?.dispose?.(); });
};

window.pauseShipViewer = function () { setViewActive('ship', false); };
window.resumeShipViewer = function () { if (_viewer) setViewActive('ship', true); };
