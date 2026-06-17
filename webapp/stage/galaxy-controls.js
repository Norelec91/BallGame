'use strict';

/* 2D pan/zoom/inertia controller for an OrthographicCamera with a pixel-sized frustum (left/right/
 * top/bottom in CSS px, so camera.zoom == px per world unit). No rotation — the galaxy is a flat
 * graph. Depends only on the camera object, so it stays a leaf module.
 *
 * Google-Maps-mobile-style gesture set, driven by Pointer Events on a DOM surface (the browser only
 * exposes input via the DOM):
 *   - one-finger drag pans, with a fling/inertia coast on release;
 *   - pinch zooms about the midpoint;
 *   - wheel zooms about the cursor (deltaMode-normalized), eased;
 *   - double-tap (touch or mouse) zooms IN about the tap point, animated;
 *   - two-finger tap zooms OUT one step, animated;
 *   - double-tap-and-drag (one finger) zooms continuously (quick-zoom);
 *   - a stationary press that didn't drag is a tap → onTap (host hit-test/select).
 *
 * A small camera-tween layer (animateTo, eased, log-space zoom) is shared by every animated zoom and
 * by the host's framing/recenter/dive moves. Any gesture cancels a running animation. update(dt) is
 * called once per frame by the host loop and advances the active animation OR the inertia coast.
 */

const DBLTAP_WINDOW = 280;   // ms: max gap between the two taps of a double-tap
const DBLTAP_MOVE = 16;      // px: max distance between the two taps
const TAP_MOVE = 6;          // px: a press that moved less than this is a tap (not a drag)
const QUICK_THRESH = 8;      // px of vertical travel that turns a held second tap into quick-zoom
const QUICKZOOM_K = 0.012;   // quick-zoom sensitivity (per px of vertical drag)
const ZOOM_STEP_IN = 2.2;    // double-tap zoom-in factor
const ZOOM_STEP_OUT = 0.5;   // two-finger-tap zoom-out factor
const WHEEL_K = 0.0018;      // wheel zoom sensitivity (per normalized deltaY px) — gentle, GMaps-like
const TWO_TAP_WINDOW = 320;  // ms: max duration of a two-finger tap
const TWO_TAP_DIST = 24;     // px: max pinch-distance change for it to count as a tap (not a pinch)
const TWO_TAP_MOVE = 24;     // px: max midpoint travel for a two-finger tap
const TWO_TAP_GAP = 200;     // ms: window for the second finger to lift after the first
const PINCH_SMOOTH = 0.4;       // EMA factor for the two-finger midpoint (pan) — responsive
const PINCH_ZOOM_SMOOTH = 0.18; // EMA factor for the pinch distance (zoom) — heavier, so zoom doesn't
                                // jitter backward ("grow then back") on noisy frames
const INERTIA_DECAY = 4.5;   // per second: gentler than before so the coast is perceptible
const MIN_VEL = 0.5;         // world units/sec below which inertia stops

const clamp01 = v => (v < 0 ? 0 : v > 1 ? 1 : v);
const easeOutCubic = t => 1 - Math.pow(1 - t, 3);
const easeInOutCubic = t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

// Two camera-motion classes (no per-caller magic numbers):
//   zoom  = anchored gesture zoom (wheel / double-tap / two-finger-tap): snappy easeOut lerp, fixed.
//   frame = camera flight across distance (recenter / dive / focus): a Google-Maps-style smooth
//           "zoom-out, pan, zoom-in" ARC (van Wijk & Nuij 2003) with distance-scaled duration (flyTo).
const MOTION = {
  zoom:  { ease: easeOutCubic, dur: 200 },   // double-tap / two-finger-tap step
  wheel: { ease: easeOutCubic, dur: 110 },   // mouse wheel: short smoothing so it keeps up (GMaps-like)
};
const FRAME_RHO = 1.0;         // arc curvature: lower = gentler (less zoom-out). √2 is the math optimum
const FRAME_MS_PER_S = 480;    // ms per unit of the arc's path length S
const FRAME_MIN = 600, FRAME_MAX = 1400;   // duration clamps (ms)

function createGalaxyControls(camera, dom, opts = {}) {
  // Zoom bounds may be numbers or getters (so the host can tie them to fitZoom, which changes on
  // resize) — e.g. a zoom-out floor relative to the whole-galaxy fit.
  const minZoomOf = typeof opts.minZoom === 'function' ? opts.minZoom : () => (opts.minZoom ?? 1e-4);
  const maxZoomOf = typeof opts.maxZoom === 'function' ? opts.maxZoom : () => (opts.maxZoom ?? 1e6);
  const onChange = opts.onChange || (() => {});
  let _camMoved = false;                          // set on any camera change; consumed by the host render governor
  const fireChange = () => { _camMoved = true; onChange(); };
  const onTap = opts.onTap || null;             // (cssX, cssY) — a stationary press
  const onRightTap = opts.onRightTap || null;   // (cssX, cssY) — desktop right-click (contextmenu)
  const onDoubleTap = opts.onDoubleTap || null; // (cssX, cssY) -> truthy if the host handled it (e.g. dive)

  let enabled = true;
  let tapEnabled = true;               // stationary taps fire onTap even when pan/zoom are disabled
  let lockTap = null;                  // { id, x, y, moved } — a tap tracked while pan/zoom are off
  const pointers = new Map();          // pointerId -> {x, y} in CSS px relative to dom
  let state = 'idle';                  // idle | pan | pinch | maybeQuick | quick
  let single = null;                   // pointerId of the active pan finger
  let multi = false;                   // gesture involved 2+ fingers → its release must not be a tap
  let moved = 0;                       // accumulated |dx|+|dy| of the current drag
  let lastMoveT = 0;
  let vx = 0, vy = 0;                   // inertia velocity (world units/sec)
  let panFresh = false;                 // first pan move after a pinch→pan handoff: skip the velocity
                                        // sample (its dt is ~0, which would fling the inertia to the edge)

  // pinch / two-finger-tap tracking
  let pinchDist = 0, pinchStartT = 0, pinchMoved = 0, midMoved = 0;
  let lastMid = { x: 0, y: 0 };
  let twoTapPending = null;            // { mid, until } after a still two-finger lift

  // double-tap / quick-zoom tracking
  let lastTapT = 0, lastTapX = 0, lastTapY = 0;
  let quick = null;                    // { anchorX, anchorY, lastY }

  // camera tween
  const _anim = { active: false, t: 0, dur: 0, from: null, to: null };

  const rect = () => dom.getBoundingClientRect();
  const frustW = () => camera.right - camera.left;
  const frustH = () => camera.top - camera.bottom;
  const localPoint = e => { const r = rect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const pinchPts = () => [...pointers.values()];
  const pinchDistance = () => { const p = pinchPts(); return Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y); };
  const pinchMid = () => { const p = pinchPts(); return { x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2 }; };
  // Guard against a degenerate gesture (e.g. a pinch where the two pointers coincide → 0/0) producing a
  // NaN/Infinity zoom: that would turn every projection into NaN and make the galaxy vanish until reload.
  const clampZoom = z => {
    if (!Number.isFinite(z)) z = camera.zoom;
    const c = Math.min(maxZoomOf(), Math.max(minZoomOf(), z));
    return Number.isFinite(c) ? c : (Number.isFinite(camera.zoom) ? camera.zoom : 1);
  };

  // CSS-pixel point (relative to dom) -> world coordinates at the current camera.
  function screenToWorld(sx, sy) {
    const z = camera.zoom;
    return { x: camera.position.x + (sx - frustW() / 2) / z, y: camera.position.y - (sy - frustH() / 2) / z };
  }

  // Apply a zoom about (sx,sy) immediately, keeping that screen point fixed (pinch / quick-zoom).
  function zoomAbout(sx, sy, factor) {
    const before = screenToWorld(sx, sy);
    camera.zoom = clampZoom(camera.zoom * factor);
    camera.updateProjectionMatrix();
    const after = screenToWorld(sx, sy);
    camera.position.x += before.x - after.x;
    camera.position.y += before.y - after.y;
    fireChange();
  }

  // Camera target that keeps (sx,sy) fixed under a zoom*factor — fed to animateTo for eased zooms.
  function zoomTarget(sx, sy, factor) {
    const z2 = clampZoom(camera.zoom * factor);
    const before = screenToWorld(sx, sy);
    return { x: before.x - (sx - frustW() / 2) / z2, y: before.y + (sy - frustH() / 2) / z2, zoom: z2 };
  }

  // ── camera tween ──────────────────────────────────────────────────────────────
  // Animate to {x, y, zoom}; zoom is interpolated in log space (geometric) for a natural feel.
  // Animate the camera to {x, y, zoom}. preset 'frame' uses the smooth zoom/pan ARC (flyTo); 'zoom'
  // (default) is a quick anchored lerp for gesture zooms (zoom interpolated in log space).
  function animateTo(target, preset) {
    if (!target) return;
    const zoom = clampZoom(target.zoom ?? camera.zoom);
    const x = target.x ?? camera.position.x, y = target.y ?? camera.position.y;
    if (preset === 'frame') { flyTo(x, y, zoom); return; }
    const m = MOTION[preset] || MOTION.zoom;
    _anim.mode = 'lerp';
    _anim.from = { x: camera.position.x, y: camera.position.y, lz: Math.log(camera.zoom) };
    _anim.to = { x, y, lz: Math.log(zoom) };
    _anim.ease = m.ease; _anim.t = 0; _anim.dur = m.dur; _anim.active = true;
  }

  // Google-Maps-style smooth zoom-and-pan (van Wijk & Nuij 2003): for a long move the camera zooms OUT
  // while panning, then zooms back IN — far recenters stay legible and never "race" across a zoomed-in
  // plane. Pure zooms (no pan) fall back to an exponential zoom. Duration scales with the path length
  // S (clamped). "Width" w = visible world units = frustW()/zoom; the arc is computed in w-space.
  function flyTo(x1, y1, zoom1) {
    const rho = FRAME_RHO, rho2 = rho * rho, rho4 = rho2 * rho2;
    const x0 = camera.position.x, y0 = camera.position.y;
    const w0 = frustW() / camera.zoom, w1 = frustW() / zoom1;
    const dx = x1 - x0, dy = y1 - y0, d2 = dx * dx + dy * dy, d1 = Math.sqrt(d2);
    const a = { x0, y0, dx, dy, w0, x1, y1, z1: zoom1, rho };
    if (!(d1 > 1e-6) || !isFinite(d1)) {
      a.pure = true; a.lw = Math.log(w1 / w0); a.S = Math.abs(a.lw) / rho;
    } else {
      const b0 = (w1 * w1 - w0 * w0 + rho4 * d2) / (2 * w0 * rho2 * d1);
      const b1 = (w1 * w1 - w0 * w0 - rho4 * d2) / (2 * w1 * rho2 * d1);
      const r0 = Math.log(Math.sqrt(b0 * b0 + 1) - b0);
      const r1 = Math.log(Math.sqrt(b1 * b1 + 1) - b1);
      a.pure = false; a.d1 = d1; a.r0 = r0; a.coshr0 = Math.cosh(r0); a.sinhr0 = Math.sinh(r0);
      a.S = (r1 - r0) / rho;
    }
    _anim.mode = 'fly'; _anim.path = a; _anim.ease = easeInOutCubic; _anim.t = 0;
    _anim.dur = Math.min(FRAME_MAX, Math.max(FRAME_MIN, Math.abs(a.S) * FRAME_MS_PER_S));
    _anim.active = true;
  }
  function cancelAnim() { _anim.active = false; }

  function stepAnim(dt) {
    _anim.t += dt * 1000;            // dt is seconds; _anim.dur is ms
    const e = _anim.dur > 0 ? clamp01(_anim.t / _anim.dur) : 1;
    if (_anim.mode === 'fly') {
      const a = _anim.path, tt = _anim.ease(e);
      let cx, cy, w;
      if (a.pure) {
        cx = a.x1; cy = a.y1; w = a.w0 * Math.exp(a.lw * tt);
      } else {
        const rs = a.rho * (tt * a.S) + a.r0;
        const u = a.w0 / (a.rho * a.rho * a.d1) * (a.coshr0 * Math.tanh(rs) - a.sinhr0);
        cx = a.x0 + u * a.dx; cy = a.y0 + u * a.dy; w = a.w0 * a.coshr0 / Math.cosh(rs);
      }
      camera.position.x = cx; camera.position.y = cy; camera.zoom = clampZoom(frustW() / w);
      camera.updateProjectionMatrix(); fireChange();
      if (e >= 1) { camera.position.set(a.x1, a.y1, camera.position.z); camera.zoom = clampZoom(a.z1); camera.updateProjectionMatrix(); _anim.active = false; }
      return;
    }
    const k = (_anim.ease || easeOutCubic)(e);
    camera.position.x = _anim.from.x + (_anim.to.x - _anim.from.x) * k;
    camera.position.y = _anim.from.y + (_anim.to.y - _anim.from.y) * k;
    camera.zoom = Math.exp(_anim.from.lz + (_anim.to.lz - _anim.from.lz) * k);
    camera.updateProjectionMatrix();
    fireChange();
    if (e >= 1) _anim.active = false;
  }

  // While pan/zoom are disabled a single stationary finger can still TAP — so a target stays
  // selectable with the camera frozen. This is a minimal path that never pans/zooms or starts
  // inertia; it only fires onTap on a still release.
  function lockTapDown(e) {
    if (!tapEnabled || lockTap) return;
    dom.setPointerCapture?.(e.pointerId);
    const p = localPoint(e);
    lockTap = { id: e.pointerId, x: p.x, y: p.y, moved: 0 };
  }
  function lockTapMove(e) {
    if (!lockTap || e.pointerId !== lockTap.id) return;
    const p = localPoint(e);
    lockTap.moved += Math.abs(p.x - lockTap.x) + Math.abs(p.y - lockTap.y);
    lockTap.x = p.x; lockTap.y = p.y;
  }
  function lockTapUp(e) {
    if (!lockTap || e.pointerId !== lockTap.id) return;
    dom.releasePointerCapture?.(e.pointerId);
    const p = localPoint(e);
    const tap = lockTap.moved < TAP_MOVE;
    lockTap = null;
    if (tap && onTap) onTap(p.x, p.y);
  }

  // ── pointer / wheel handlers ────────────────────────────────────────────────────
  function onPointerDown(e) {
    if (!enabled) { lockTapDown(e); return; }
    dom.setPointerCapture?.(e.pointerId);
    const p = localPoint(e);
    pointers.set(e.pointerId, p);
    cancelAnim(); vx = vy = 0;

    if (pointers.size === 1) {
      multi = false;                   // fresh gesture: a clean single-finger press can be a tap
      const now = performance.now();
      const isDouble = (now - lastTapT) < DBLTAP_WINDOW && Math.hypot(p.x - lastTapX, p.y - lastTapY) < DBLTAP_MOVE;
      if (isDouble) {
        // Second tap of a double: hold for quick-zoom; a stationary release becomes a zoom-in.
        state = 'maybeQuick';
        quick = { anchorX: lastTapX, anchorY: lastTapY, lastY: p.y, startY: p.y };
        lastTapT = 0;                  // consume so a third tap doesn't chain
      } else {
        state = 'pan'; single = e.pointerId; moved = 0; lastMoveT = performance.now();
      }
    } else if (pointers.size === 2) {
      state = 'pinch'; multi = true;   // a multi-touch gesture never ends in a tap/select
      pinchDist = pinchDistance(); pinchStartT = performance.now();
      pinchMoved = 0; midMoved = 0; lastMid = pinchMid();
      twoTapPending = null;
    }
  }

  function onPointerMove(e) {
    if (!enabled) { lockTapMove(e); return; }
    if (!pointers.has(e.pointerId)) return;
    const cur = localPoint(e);

    if (state === 'pinch' && pointers.size >= 2) {
      pointers.set(e.pointerId, cur);
      const rawMid = pinchMid(), rawDist = pinchDistance();
      // Two-finger zoom AND pan (GMaps-style), applied INCREMENTALLY for stability: low-pass (EMA) the
      // noisy midpoint/distance, then pan by the midpoint delta and zoom about the midpoint. No absolute
      // re-anchoring → no forward/back oscillation when zooming and panning together. A symmetric pinch
      // (midpoint still) doesn't slide; dragging both fingers pans.
      const mx = lastMid.x + (rawMid.x - lastMid.x) * PINCH_SMOOTH;
      const my = lastMid.y + (rawMid.y - lastMid.y) * PINCH_SMOOTH;
      const dist = pinchDist + (rawDist - pinchDist) * PINCH_ZOOM_SMOOTH;
      const dmx = mx - lastMid.x, dmy = my - lastMid.y;
      if (pinchDist > 0 && dist > 0) {
        camera.position.x -= dmx / camera.zoom;      // pan with the (smoothed) midpoint movement
        camera.position.y += dmy / camera.zoom;
        zoomAbout(mx, my, dist / pinchDist);         // zoom about the midpoint (also updates + onChange)
      }
      midMoved += Math.hypot(dmx, dmy); lastMid = { x: mx, y: my };
      pinchMoved += Math.abs(dist - pinchDist); pinchDist = dist;
      vx = vy = 0;   // a two-finger gesture builds no coast inertia (avoids the midpoint-jump fling)
      return;
    }
    if (state === 'maybeQuick') {
      pointers.set(e.pointerId, cur);
      if (Math.abs(cur.y - quick.startY) > QUICK_THRESH) { state = 'quick'; quick.lastY = cur.y; }
      return;
    }
    if (state === 'quick') {
      const dy = cur.y - quick.lastY; quick.lastY = cur.y;
      pointers.set(e.pointerId, cur);
      if (dy) zoomAbout(quick.anchorX, quick.anchorY, Math.exp(-dy * QUICKZOOM_K));
      return;
    }
    if (state === 'pan' && e.pointerId === single) {
      const prev = pointers.get(e.pointerId);
      pointers.set(e.pointerId, cur);
      const dx = cur.x - prev.x, dy = cur.y - prev.y;
      moved += Math.abs(dx) + Math.abs(dy);
      const z = camera.zoom;
      camera.position.x -= dx / z; camera.position.y += dy / z;
      const now = performance.now(), dt = Math.max(10, now - lastMoveT) / 1000;
      if (panFresh) { vx = vy = 0; panFresh = false; }   // first move after a pinch handoff: no spike
      else { vx = (-dx / z) / dt; vy = (dy / z) / dt; }
      lastMoveT = now;
      fireChange();
      return;
    }
    pointers.set(e.pointerId, cur);
  }

  function onPointerUp(e) {
    if (!enabled) { lockTapUp(e); return; }
    if (!pointers.has(e.pointerId)) return;
    dom.releasePointerCapture?.(e.pointerId);
    const p = localPoint(e);
    pointers.delete(e.pointerId);

    if (state === 'maybeQuick') {
      // Released without dragging → double-tap zoom IN (host may instead handle it, e.g. dive).
      state = pointers.size ? state : 'idle';
      const handled = onDoubleTap && onDoubleTap(p.x, p.y);
      if (!handled) animateTo(zoomTarget(p.x, p.y, ZOOM_STEP_IN), 'zoom');
      return;
    }
    if (state === 'quick') { state = pointers.size ? 'quick' : 'idle'; return; }

    if (state === 'pinch') {
      if (pointers.size === 1) {
        const elapsed = performance.now() - pinchStartT;
        if (elapsed < TWO_TAP_WINDOW && pinchMoved < TWO_TAP_DIST && midMoved < TWO_TAP_MOVE) {
          twoTapPending = { mid: lastMid, until: performance.now() + TWO_TAP_GAP };
          state = 'idle';
        } else {
          // Pinch→one-finger pan handoff: keep panning with the surviving finger. Reset inertia and
          // skip the next velocity sample — the midpoint→single-finger jump (with a ~0 dt) would
          // otherwise produce a huge velocity and fling the map to the edge on release.
          const [id] = [...pointers.keys()];
          single = id; state = 'pan'; moved = 0; lastMoveT = performance.now();
          vx = vy = 0; panFresh = true;
        }
        pinchDist = 0;
        return;
      }
      if (pointers.size === 0) { state = 'idle'; pinchDist = 0; }
    }

    if (pointers.size === 0) {
      if (twoTapPending && performance.now() < twoTapPending.until) {
        animateTo(zoomTarget(twoTapPending.mid.x, twoTapPending.mid.y, ZOOM_STEP_OUT), 'zoom');
        twoTapPending = null; state = 'idle'; return;
      }
      if (state === 'pan') {
        const wasTap = moved < TAP_MOVE && !multi;   // not a tap if the gesture used 2+ fingers
        state = 'idle';
        if (wasTap) {
          lastTapT = performance.now(); lastTapX = p.x; lastTapY = p.y;
          vx = vy = 0;
          if (onTap) onTap(p.x, p.y);
        }
      } else state = 'idle';
    }
  }

  function onWheel(e) {
    if (!enabled) return;
    e.preventDefault();
    vx = vy = 0;
    const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 120 : 1;   // line / page → px
    const p = localPoint(e);
    animateTo(zoomTarget(p.x, p.y, Math.exp(-e.deltaY * unit * WHEEL_K)), 'wheel');
  }

  // ── per-frame update (host loop) ─────────────────────────────────────────────────
  function update(dt) {
    if (!enabled) return;
    if (_anim.active) { stepAnim(dt); return; }      // animation overrides inertia
    if (state !== 'idle' || pointers.size > 0 || (vx === 0 && vy === 0)) {
      // cancel a stale two-finger-tap window if a finger lingered
      if (twoTapPending && performance.now() >= twoTapPending.until) twoTapPending = null;
      return;
    }
    camera.position.x += vx * dt; camera.position.y += vy * dt;
    const decay = Math.exp(-INERTIA_DECAY * dt);
    vx *= decay; vy *= decay;
    if (Math.hypot(vx, vy) < MIN_VEL) vx = vy = 0;
    fireChange();
  }

  // Desktop right-click: suppress the browser context menu over the map and forward as onRightTap (host
  // turns it into "move here"). Skipped on touch (coarse pointer) so a long-press never moves the ship.
  function onContextMenu(e) {
    e.preventDefault();
    if (!onRightTap) return;
    if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) return;
    const p = localPoint(e);
    onRightTap(p.x, p.y);
  }

  dom.addEventListener('pointerdown', onPointerDown);
  dom.addEventListener('pointermove', onPointerMove);
  dom.addEventListener('pointerup', onPointerUp);
  dom.addEventListener('pointercancel', onPointerUp);
  dom.addEventListener('wheel', onWheel, { passive: false });
  dom.addEventListener('contextmenu', onContextMenu);

  return {
    update,
    // Did the camera change since the last call? Consumed once per frame by the render governor (P1).
    consumeMoved() { const m = _camMoved; _camMoved = false; return m; },
    screenToWorld,
    animateTo,
    cancelAnim,
    // Idempotent: a no-op when already in the target state — so a repeated enable()/disable() can't
    // clobber an in-progress lock-tap before its release fires onTap.
    enable() { if (enabled) return; enabled = true; lockTap = null; },
    disable() {
      if (!enabled) return;
      enabled = false; state = 'idle';
      for (const id of pointers.keys()) dom.releasePointerCapture?.(id);
      if (lockTap) { dom.releasePointerCapture?.(lockTap.id); lockTap = null; }
      pointers.clear(); vx = vy = 0; _anim.active = false; twoTapPending = null;
    },
    setTapEnabled(b) { tapEnabled = !!b; if (!b) lockTap = null; },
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
