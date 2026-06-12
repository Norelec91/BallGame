// Entry for the Svelte islands bundle (built by Vite to webapp/svelte-dist/ballgame-svelte.js and
// loaded by index.html). Mounts each island onto its host element in the existing DOM; the vanilla
// app keeps running, state is shared via the externalized app-state.js.
import { mount } from 'svelte';
import Topbar from './Topbar.svelte';

const topbarHost = document.getElementById('topbar-ship-status');
if (topbarHost) {
  topbarHost.replaceChildren();        // drop the static placeholder spans
  mount(Topbar, { target: topbarHost });
}
