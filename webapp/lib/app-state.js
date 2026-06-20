'use strict';

/* Ball Game shared global state — now backed by native Svelte stores.
 *
 * Each top-level reactive key is a real Svelte `writable` (the genuine reactive source of truth);
 * `store.js`'s `sStore(key)` hands those writables straight to components as `$key`. `S` is kept as a
 * thin Proxy *facade* over the writables so the imperative engine/scene code (app-core, the galaxy/planet three.js islands) can keep
 * reading/writing `S.foo` directly — that 1456-line engine can't become components, so the facade stays.
 *
 * Reads hit a plain `_data` mirror (O(1) — the map loop reads `S` every frame); writes update the mirror
 * AND `store.set(value)`. Same caveat as before: nested mutations (`S.ship.energy = x`) don't notify;
 * only a top-level assignment (`S.ship = obj`) does — use `touch(key)` (store.js) after a nested change.
 *
 * `RT` holds non-reactive runtime handles (streams, timers, abort, animation) and stays a plain object.
 */

import { writable } from 'svelte/store';

// ── Initial reactive state (localStorage-backed where applicable) ────────────
const _initial = {
  token: localStorage.getItem('auth_token'),
  player: JSON.parse(localStorage.getItem('player') || 'null'),
  ship: null,
  planets: [],
  currentPlanet: null,
  // No route until boot() decides (login vs resume). Starting on 'map' made the Router mount Map before
  // boot redirected, and Map's async onMount added body.world-interactive AFTER it was unmounted — leaving
  // the transparent #world-input layer intercepting taps on the login screen.
  route: null,
  notifOpen: false,
  doronzoStatus: null,
  notifications: [],
  unreadCount: 0,
  soundEnabled: localStorage.getItem('sound_enabled') !== '0',
  musicEnabled: localStorage.getItem('music_enabled') !== '0',
  onTransferComplete: null, // set by ship view for in-place update after load/unload
  serverClockOffsetMs: 0,
  edges: [],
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

// ── S: imperative facade over the writables (reads = mirror, writes = mirror + store) ─────────────
const S = new Proxy(_data, {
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
};

// Re-emit a key's store after an in-place NESTED mutation (e.g. `S.ship.current_node_id = …`): a nested
// write updates the `_data` mirror but not the writable, so subscribers ($ship) won't see it. Call this
// after such a change. (Top-level assignments — `S.ship = obj` — already notify via the Proxy setter.)
export function touch(key) { storeOf(key).set(_data[key]); }

export { S, RT, storeOf };
