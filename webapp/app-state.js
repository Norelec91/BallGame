'use strict';

/* Ball Game shared global state.
 *
 * This module is the single "swap point" for a future Vue.js port: it is the leaf
 * of the import graph (it imports nothing from the app), so the rest of the code
 * keeps reading and writing `S` the same way while only this file is eventually
 * replaced by a reactive store.
 *
 * `S` is the reactive shared state, wrapped in a transparent Proxy plus a tiny
 * pub/sub shim so top-level assignments can notify subscribers (prefiguring Vue
 * reactivity). `RT` holds the non-reactive runtime handles (streams, timers,
 * abort controllers, animation) which do not belong in reactive state.
 */

// ── Pub/sub shim (prefigures Vue reactivity) ─────────────────────────────────
const _subs = new Map(); // key -> Set<fn>

// Subscribe `fn` to assignments of one key or an array of keys. Returns an
// unsubscribe function.
function subscribe(keys, fn) {
  const list = Array.isArray(keys) ? keys : [keys];
  for (const k of list) (_subs.get(k) ?? _subs.set(k, new Set()).get(k)).add(fn);
  return () => { for (const k of list) _subs.get(k)?.delete(fn); };
}

function notify(key, value) {
  const fns = _subs.get(key);
  if (fns) for (const fn of fns) { try { fn(value, key); } catch (e) { console.error(e); } }
}

// ── Reactive shared state ────────────────────────────────────────────────────
const _data = {
  token: localStorage.getItem('auth_token'),
  player: JSON.parse(localStorage.getItem('player') || 'null'),
  ship: null,
  planets: [],
  currentPlanet: null,
  route: 'map',
  notifOpen: false,
  missionObjective: null,
  missionTargetPlanet: null,
  doronzoStatus: null,
  pendingOnboardingModalObjective: null,
  pendingOnboardingModalRoute: null,
  onboardingModalGestureArmed: false,
  firstVoyageTargetNodeId: null,
  lastOnboardingStep: null,
  notifications: [],
  unreadCount: 0,
  soundEnabled: localStorage.getItem('sound_enabled') !== '0',
  musicEnabled: localStorage.getItem('music_enabled') !== '0',
  transferCtx: null,        // {direction, itemId, itemName, max, planetId}
  onTransferComplete: null, // set by ship view for in-place update after load/unload
  serverClockOffsetMs: 0,
  mapOffset: { x: 0, y: 0 },
  mapScale: 1,
  edges: [],
  navHistory: [],
  navParams: null,
};

// Transparent Proxy: existing `S.foo` reads/writes are unchanged; top-level
// assignments additionally notify subscribers. Dynamically-added fields
// (S.mapCamera, S.shipBalls, S.nodeCoords, …) keep working and notify harmlessly.
const S = new Proxy(_data, {
  set(target, key, value) { target[key] = value; notify(key, value); return true; },
});

// ── Non-reactive runtime handles (streams, timers, abort, animation) ─────────
const RT = {
  sseSource: null,
  screenAbort: null,
  etaInterval: null,
  travelAnim: null,
};

export { S, RT, subscribe };
