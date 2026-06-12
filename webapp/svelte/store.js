// Svelte stores over the shared app state. app-state.js's S is a Proxy whose set-trap notifies the
// pub/sub shim on top-level assignment; sStore(key) is a Svelte readable that mirrors S[key] and
// updates whenever S[key] is reassigned (loadShip, SSE, navigate, …). Nested mutations
// (S.ship.energy = x) aren't top-level assignments, so they don't notify — same caveat as the shim.
// app-state.js is externalized by vite.config.js, so this reads the SAME S the vanilla app mutates.
import { readable } from 'svelte/store';
import { S, subscribe } from '../app-state.js';

export function sStore(key) {
  return readable(S[key], (set) => {
    set(S[key]);                              // initial value
    return subscribe(key, (value) => set(value));   // updates; returns the unsubscribe fn
  });
}
