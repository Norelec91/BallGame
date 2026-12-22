'use strict';

/* Ball Game shared global state — now backed by native Svelte stores.
 *
 * Each top-level reactive key is a real Svelte `writable` (the genuine reactive source of truth);
 * `store.js`'s `sStore(key)` hands those writables straight to components as `$key`. `S` is kept as a
 * thin Proxy *facade* over the writables so the imperative engine/scene code (app-core, the galaxy/planet three.js islands) can keep
 * reading/writing `S.foo` directly — that 1456-line engine can't become components, so the facade stays.
 *
 * Reads hit a plain `_data` mirror (O(1) — the map loop reads `S` every frame); writes update the mirror
 * AND `store.set(value)`. Top-level assignment (`S.ship = obj`) always notifies. NESTED writes
 * (`S.ship.energy = x`) notify automatically for the deep-reactive object keys (see DEEP_REACTIVE_KEYS
 * below); for the other keys — arrays like `planets` — call `touch(key)` after a nested change, or
 * `mutateSilently(key, fn)` to update the mirror without notifying.
 *
 * `RT` holds non-reactive runtime handles (streams, timers, abort, animation) and stays a plain object.
 */

import { writable } from 'svelte/store';

// Boot-time reads of persisted state must never throw: this module runs at import, so a locked-down
// localStorage (Safari private mode) or a corrupt persisted value would otherwise brick the whole app
// with a white screen. Fall back to logged-out instead.
function _lsGet(key) { try { return localStorage.getItem(key); } catch { return null; } }
function _persisted(key) { try { return JSON.parse(_lsGet(key) || 'null'); } catch { return null; } }

// ── Initial reactive state (localStorage-backed where applicable) ────────────
const _initial = {
  token: _lsGet('auth_token'),
  player: _persisted('player'),
  ship: null,
  planets: [],
  currentPlanet: null,
  // No route until boot() decides (login vs resume). Starting on 'map' made the Router mount Map before
  // boot redirected, and Map's async onMount added body.world-interactive AFTER it was unmounted — leaving
  // the transparent #world-input layer intercepting taps on the login screen.
  route: null,
  notifOpen: false,
  notifications: [],
  unreadCount: 0,
  soundEnabled: _lsGet('sound_enabled') !== '0',
  musicEnabled: _lsGet('music_enabled') !== '0',
  onTransferComplete: null, // set by ship view for in-place update after load/unload
  serverClockOffsetMs: 0,
  edges: [],
  waypoints: [],            // the player's jump waypoints (GET /waypoints): ringed on the map, listed on the ship
  navHistory: [],
  navParams: null,
};

// Fast-read mirror + one native writable per key.
const _data = { ..._initial };
const _stores = new Map();

// Get (or lazily create) the writable for a key — so dynamically-added keys (S.mapCamera3, S.nodeCoords,
// S.shipBalls, …) become real stores on first use too.
function storeOf(key) {
  let s = _stores.get(key);
  if (!s) { s = writable(_data[key]); _stores.set(key, s); }
  return s;
}
for (const k of Object.keys(_initial)) _stores.set(k, writable(_initial[k]));

// ── deep reactivity for object-valued keys (removes the nested-mutation touch() footgun) ──────────────
// For these singleton-object keys we also mutate in place (`S.ship.energy = …`), so `S.<key>` returns a
// cached write-through Proxy: a nested set writes through AND notifies the writable, so $ship/$player react
// without a manual touch(). Arrays (planets, notifications, edges) are deliberately EXCLUDED — the engine
// hot-reads them every frame, so wrapping their elements would tax the render loop; update those by
// wholesale reassignment or touch(). High-frequency silent writes (the energy interpolation) deliberately
// bypass notification via mutateSilently().
const DEEP_REACTIVE_KEYS = new Set(['ship', 'player', 'currentPlanet']);
const _proxyCache = new WeakMap();   // raw object -> its write-through Proxy (stable identity, no per-get alloc)
function _reactiveWrap(key, obj) {
  if (obj === null || typeof obj !== 'object') return obj;
  let p = _proxyCache.get(obj);
  if (!p) {
    p = new Proxy(obj, {
      set(t, prop, value) { t[prop] = value; storeOf(key).set(t); return true; },
      deleteProperty(t, prop) { delete t[prop]; storeOf(key).set(t); return true; },
    });
    _proxyCache.set(obj, p);
  }
  return p;
}

// Apply a nested mutation WITHOUT notifying — for high-frequency writes (e.g. the ship energy
// interpolation) that drive their own local display and must not churn every subscriber each tick.
export function mutateSilently(key, fn) { fn(_data[key]); }

// ── S: imperative facade over the writables (reads = mirror, writes = mirror + store) ─────────────
const S = new Proxy(_data, {
  get(target, key) {
    return DEEP_REACTIVE_KEYS.has(key) ? _reactiveWrap(key, target[key]) : target[key];
  },
  set(target, key, value) {
    target[key] = value;
    storeOf(key).set(value);
    return true;
  },
});

// ── Non-reactive runtime handles (streams, timers, abort, animation) ─────────
const RT = {
  sseSource: null,
  screenAbort: null,
  etaInterval: null,
  travelAnim: null,
  recenterOnShip: false,   // set after an instant jump: the map centres on the ship on its next frame
};

// Re-emit a key's store after an in-place NESTED mutation of a key NOT in DEEP_REACTIVE_KEYS (e.g. an
// array element: `S.planets[i].x = …`): such a write updates the `_data` mirror but not the writable, so
// subscribers won't see it. Call this after the change. (Deep-reactive keys and top-level assignments —
// `S.ship = obj` — already notify on their own.)
export function touch(key) { storeOf(key).set(_data[key]); }

export { S, RT, storeOf };
