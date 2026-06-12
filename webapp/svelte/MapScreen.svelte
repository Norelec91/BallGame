<script>
  // Map screen wrapper. Reuses the vanilla renderThreeMap (app-map.js) — it builds the map panels +
  // the transparent #map-canvas input surface into THIS container (the DOM overlay), while the galaxy
  // itself renders on the shared WebGL stage behind the UI. On unmount the map's rAF loop self-cleans
  // (it exits once #map-canvas leaves the DOM). This keeps the ~1000-line map controller as the map
  // engine instead of rewriting it.
  import { onMount } from 'svelte';
  import { renderThreeMap } from '../app-map.js';

  let host;
  onMount(() => { renderThreeMap({ container: host }); });
</script>

<div bind:this={host} style="height:100%"></div>
