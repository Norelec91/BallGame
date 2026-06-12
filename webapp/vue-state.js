'use strict';

/* Bridge between the shared app state (app-state.js) and Vue reactivity, for the incremental Vue
 * port. `S` is a Proxy whose set-trap notifies the pub/sub shim on top-level assignment; `useS(key)`
 * returns a Vue ref that mirrors S[key] and updates whenever S[key] is reassigned (loadShip, SSE,
 * navigate, …). Nested mutations (S.ship.energy = x) are not top-level assignments, so they don't
 * notify — same caveat as the shim; the eventual swap of app-state.js for a Vue reactive store
 * removes this bridge entirely. (See the map-state-not-reactive memory.)
 */

import { ref, onUnmounted, getCurrentInstance } from 'vue';
import { S, subscribe } from './app-state.js';

export function useS(key) {
  const r = ref(S[key]);
  const stop = subscribe(key, (value) => { r.value = value; });
  // Auto-cleanup when used inside a component; harmless to keep when used app-wide.
  if (getCurrentInstance()) onUnmounted(stop);
  return r;
}
