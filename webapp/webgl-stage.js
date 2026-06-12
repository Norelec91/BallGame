'use strict';

/* The single persistent WebGL "stage": one canvas + one THREE.WebGLRenderer that sits BEHIND the DOM
 * UI as the app's base layer. The UI (Svelte/DOM) is the overlay on top; screens that want to show 3D
 * make their region transparent and the stage shows through.
 *
 * One context replaces the old per-screen canvases (galaxy on #map-canvas, planet on a parked canvas):
 * - the canvas is mounted as the FIRST child of #app, so it paints above #app's background/scanline but
 *   below the UI (#top-bar/#main/#tab-bar) — no change to the app shell, only the screens that reveal
 *   the 3D go transparent;
 * - rendering is multi-viewport: a "view" draws into either the FULL canvas (the galaxy map) or a
 *   DOM-rect via scissor (the planet globe in its slot), synced each frame to the element's rect;
 * - the shared rAF loop runs only while ≥1 view is active, so the GPU is idle on opaque screens.
 *
 * A view is registered with { frame() } and toggled with setViewActive(name, on). Its frame() picks a
 * viewport via setViewportFull()/setViewportRect(rect) and then calls getRenderer().render(scene, cam).
 */

import * as THREE from 'three';

let _canvas = null;
let _renderer = null;
let _W = 0, _H = 0;
const _views = new Map();   // name -> { frame, active }
let _raf = null;

function _mount() {
  if (_canvas) return;
  _canvas = document.createElement('canvas');
  _canvas.id = 'webgl-stage';
  // Fixed, full-viewport, behind the UI, click-through. Stays the FIRST child of #app so the DOM UI
  // (and each screen's own background) paints on top; the canvas itself is transparent where no view
  // draws, so #app's background/scanline shows through unchanged on opaque screens.
  _canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:-1;';
  const app = document.getElementById('app') || document.body;
  app.insertBefore(_canvas, app.firstChild);

  // stencil: true is required for the planet's circular clip (planet-viewer.js); r163+ defaults it off.
  _renderer = new THREE.WebGLRenderer({ canvas: _canvas, antialias: true, alpha: true, stencil: true });
  _renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  _renderer.setClearColor(0x000000, 0);
  _renderer.autoClear = false;          // we clear once per frame across all viewports
  _renderer.setScissorTest(true);

  _resize();
  window.addEventListener('resize', _resize);
}

function _resize() {
  _W = window.innerWidth;
  _H = window.innerHeight;
  if (_renderer) _renderer.setSize(_W, _H, false);
  for (const v of _views.values()) if (v.active && v.resize) v.resize();
}

function _loop() {
  _raf = requestAnimationFrame(_loop);
  // No global clear here: each view clears its OWN viewport/scissor box right before it renders, and
  // only on frames it actually draws. A global per-frame clear would erase a throttled view (e.g. the
  // half-rate planet) on its skipped frames, making it flicker. clearStage() handles teardown instead.
  let any = false;
  for (const v of _views.values()) {
    if (!v.active) continue;
    any = true;
    try { v.frame(); } catch (e) { console.warn('webgl-stage view frame:', e); }
  }
  if (!any) { clearStage(); cancelAnimationFrame(_raf); _raf = null; }   // clear + pause when nothing is visible
}

function _ensureLoop() { if (!_raf) _loop(); }

// ── public API ────────────────────────────────────────────────────────────────

export function getRenderer() { _mount(); return _renderer; }
export function getCanvas() { _mount(); return _canvas; }
export function stageSize() { return { W: _W, H: _H }; }

// Register a view. def.frame() sets a viewport (full or rect) and renders; def.resize() is optional.
export function registerView(name, def) { _mount(); _views.set(name, { ...def, active: false }); }
export function removeView(name) { _views.delete(name); }

export function setViewActive(name, on) {
  const v = _views.get(name);
  if (!v) return;
  v.active = !!on;
  if (on) { if (v.resize) v.resize(); _ensureLoop(); }
}

// Clear the whole canvas to transparent (e.g. when a view leaves so its last frame doesn't linger
// behind the next screen). Safe to call from a view driven by its own loop (the galaxy via Map.svelte).
export function clearStage() {
  _mount();
  _renderer.setScissorTest(false);
  _renderer.clear(true, true, true);
  _renderer.setScissorTest(true);
}

// Render across the whole canvas (the galaxy map).
export function setViewportFull() {
  _renderer.setViewport(0, 0, _W, _H);
  _renderer.setScissor(0, 0, _W, _H);
}

// Render into a DOM rect (CSS px, top-left origin from getBoundingClientRect) — the planet slot.
// Returns false when the rect is empty/off-screen so the caller can skip rendering that frame.
export function setViewportRect(rect) {
  if (!rect || rect.width <= 0 || rect.height <= 0) return false;
  if (rect.bottom <= 0 || rect.top >= _H || rect.right <= 0 || rect.left >= _W) return false;
  const y = _H - (rect.top + rect.height);   // WebGL viewport origin is bottom-left
  _renderer.setViewport(rect.left, y, rect.width, rect.height);
  _renderer.setScissor(rect.left, y, rect.width, rect.height);
  return true;
}
