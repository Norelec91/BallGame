'use strict';

/* Small 2D pan/zoom/inertia controller for an OrthographicCamera with a pixel-sized frustum
 * (left/right/top/bottom in CSS px, so camera.zoom == px per world unit). Drag pans, wheel and
 * pinch zoom toward the cursor, and a released drag coasts with damping. No rotation — the galaxy
 * is a flat graph — so this cleanly replaces Leaflet's gesture handling for the three.js scene.
 * Depends on nothing (operates on the camera object), so it stays a leaf module.
 */

function createGalaxyControls(camera, dom, opts = {}) {
  const minZoom = opts.minZoom ?? 1e-4;
  const maxZoom = opts.maxZoom ?? 1e6;
  const onChange = opts.onChange || (() => {});
  const onTap = opts.onTap || null;   // (cssX, cssY) => void — a press that did not become a drag

  let enabled = true;
  const pointers = new Map();          // pointerId -> {x, y} in CSS px relative to dom
  let dragging = false;
  let pinchDist = 0;
  let vx = 0, vy = 0;                   // inertia velocity, world units / sec
  let lastMoveT = 0;
  let moved = 0;

  const rect = () => dom.getBoundingClientRect();
  const frustW = () => camera.right - camera.left;
  const frustH = () => camera.top - camera.bottom;

  // CSS-pixel point (relative to dom) -> world coordinates at the current camera.
  function screenToWorld(sx, sy) {
    const z = camera.zoom;
    return {
      x: camera.position.x + (sx - frustW() / 2) / z,
      y: camera.position.y - (sy - frustH() / 2) / z,
    };
  }

  const clampZoom = z => Math.min(maxZoom, Math.max(minZoom, z));

  function zoomAbout(sx, sy, factor) {
    const before = screenToWorld(sx, sy);
    camera.zoom = clampZoom(camera.zoom * factor);
    camera.updateProjectionMatrix();
    const after = screenToWorld(sx, sy);
    camera.position.x += before.x - after.x;
    camera.position.y += before.y - after.y;
    onChange();
  }

  const localPoint = e => { const r = rect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const pinchPts = () => [...pointers.values()];
  const pinchDistance = () => { const p = pinchPts(); return Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y); };
  const pinchMid = () => { const p = pinchPts(); return { x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2 }; };

  function onPointerDown(e) {
    if (!enabled) return;
    dom.setPointerCapture?.(e.pointerId);
    pointers.set(e.pointerId, localPoint(e));
    vx = vy = 0;
    if (pointers.size === 1) { dragging = true; moved = 0; lastMoveT = performance.now(); }
    else if (pointers.size === 2) { dragging = false; pinchDist = pinchDistance(); }
  }

  function onPointerMove(e) {
    if (!enabled || !pointers.has(e.pointerId)) return;
    const cur = localPoint(e);
    const prev = pointers.get(e.pointerId);
    pointers.set(e.pointerId, cur);

    if (pointers.size >= 2) {                       // pinch: zoom about the midpoint
      const mid = pinchMid();
      const dist = pinchDistance();
      if (pinchDist > 0 && dist > 0) zoomAbout(mid.x, mid.y, dist / pinchDist);
      pinchDist = dist;
      return;
    }
    if (!dragging) return;
    const dx = cur.x - prev.x, dy = cur.y - prev.y;
    moved += Math.abs(dx) + Math.abs(dy);
    const z = camera.zoom;
    camera.position.x -= dx / z;
    camera.position.y += dy / z;
    const now = performance.now();
    const dt = Math.max(1, now - lastMoveT) / 1000;
    vx = (-dx / z) / dt;
    vy = (dy / z) / dt;
    lastMoveT = now;
    onChange();
  }

  function onPointerUp(e) {
    if (!pointers.has(e.pointerId)) return;
    dom.releasePointerCapture?.(e.pointerId);
    const wasClick = dragging && moved < 6;
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinchDist = 0;
    if (pointers.size === 0) {
      dragging = false;
      if (wasClick && onTap) { const p = localPoint(e); onTap(p.x, p.y); vx = vy = 0; }
    }
  }

  function onWheel(e) {
    if (!enabled) return;
    e.preventDefault();
    const p = localPoint(e);
    zoomAbout(p.x, p.y, Math.exp(-e.deltaY * 0.0015));
  }

  // Called each frame with the frame delta (seconds): coast after a released drag.
  function update(dt) {
    if (!enabled || dragging || pointers.size > 0 || (vx === 0 && vy === 0)) return;
    camera.position.x += vx * dt;
    camera.position.y += vy * dt;
    const decay = Math.pow(0.0025, dt);             // ~99.75% damped per second
    vx *= decay; vy *= decay;
    if (Math.abs(vx) < 0.01 && Math.abs(vy) < 0.01) vx = vy = 0;
    onChange();
  }

  dom.addEventListener('pointerdown', onPointerDown);
  dom.addEventListener('pointermove', onPointerMove);
  dom.addEventListener('pointerup', onPointerUp);
  dom.addEventListener('pointercancel', onPointerUp);
  dom.addEventListener('wheel', onWheel, { passive: false });

  return {
    update,
    screenToWorld,
    enable() { enabled = true; },
    disable() { enabled = false; dragging = false; pointers.clear(); vx = vy = 0; },
    dispose() {
      dom.removeEventListener('pointerdown', onPointerDown);
      dom.removeEventListener('pointermove', onPointerMove);
      dom.removeEventListener('pointerup', onPointerUp);
      dom.removeEventListener('pointercancel', onPointerUp);
      dom.removeEventListener('wheel', onWheel);
    },
  };
}

export { createGalaxyControls };
