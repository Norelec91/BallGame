// Svelte stores over the shared app state. State now lives in native Svelte `writable`s inside
// app-state.js; `sStore(key)` hands the actual writable to a component as `$key`. `S` is the imperative
// facade the engine still reads/writes (loadShip, SSE, navigate, …). Nested mutations (S.ship.energy = x)
// aren't top-level assignments, so they don't notify — call `touch('ship')` after one.
import { S, RT, storeOf } from '../lib/app-state.js';

export { S, RT };

// The native Svelte writable backing this key (use as `const ship = sStore('ship')` → `$ship`).
export function sStore(key) {
  return storeOf(key);
}

// Assign a top-level S key (updates the mirror and notifies the writable's subscribers).
export function setS(key, value) { S[key] = value; }

// Re-emit a key after an in-place nested mutation (e.g. S.ship.energy changed): re-set the current
// reference; Svelte's writable.set always notifies for objects, re-running subscribers.
export function touch(key) { storeOf(key).set(S[key]); }
