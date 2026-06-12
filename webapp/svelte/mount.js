// Screen-mount bridge for the incremental Svelte port. The vanilla app-core stays the engine
// (boot, auth, SSE, onboarding, routing); Svelte re-registers route handlers (in main.js) that mount
// a .svelte screen into #main instead of building innerHTML. This tracks the current screen and
// destroys it when navigating away (incl. to a still-vanilla screen), so timers/subscriptions in
// onDestroy run.
import { mount, unmount } from 'svelte';
import { main } from '../app-core.js';
import { subscribe } from '../app-state.js';

let current = null;   // { instance, route }

export function mountScreen(Component, props = {}, route) {
  destroyCurrent();
  const target = main();
  if (!target) return;
  target.replaceChildren();   // _doNavigate already cleared #main; belt-and-suspenders
  current = { instance: mount(Component, { target, props }), route };
}

export function destroyCurrent() {
  if (!current) return;
  try { unmount(current.instance); } catch (_) { /* already gone */ }
  current = null;
}

// Navigating to a different route (Svelte or vanilla) tears down the current Svelte screen.
subscribe('route', (r) => { if (current && current.route !== r) destroyCurrent(); });
