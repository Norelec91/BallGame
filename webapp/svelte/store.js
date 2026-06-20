// Svelte stores over the shared app state. State now lives in native Svelte `writable`s inside
// app-state.js; `sStore(key)` hands the actual writable to a component as `$key`. `S` is the imperative
// facade the engine still reads/writes (loadShip, SSE, navigate, …). Nested mutations (S.ship.energy = x)
// aren't top-level assignments, so they don't notify — call `touch('ship')` after one.
import { S, RT, storeOf, touch, mutateSilently } from '../lib/app-state.js';

export { S, RT, touch, mutateSilently };

// The native Svelte writable backing this key (use as `const ship = sStore('ship')` → `$ship`).
export function sStore(key) {
  return storeOf(key);
}

// Assign a top-level S key (updates the mirror and notifies the writable's subscribers).
export function setS(key, value) { S[key] = value; }
