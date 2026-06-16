import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

// Builds the whole app into one ES bundle (ballgame-svelte.js) served statically by FastAPI. Everything
// — the .svelte UI (webapp/svelte/), the engine + state + leaf modules (webapp/lib/) — is BUNDLED.
// The only files kept EXTERNAL (loose .js, loaded at runtime) are the three.js stage cluster below
// (webapp/stage/): the UI rides on top of that persistent WebGL stage, and the engine dynamic-imports
// galaxy-scene at runtime while planet-viewer is loaded by index.html (sharing the webgl-stage
// singleton). `three` stays external (resolved by the index.html import map).
const MAP_CLUSTER = new Set([
  'galaxy-scene.js', 'galaxy-controls.js', 'webgl-stage.js', 'planet-viewer.js',
]);
export default defineConfig({
  plugins: [svelte({ emitCss: false })],   // inject component CSS via JS (no extra stylesheet)
  build: {
    outDir: 'webapp/svelte-dist',
    emptyOutDir: true,
    target: 'es2020',
    minify: true,
    rollupOptions: {
      input: 'webapp/svelte/main.js',
      external: (id) => {
        if (id === 'three') return true;
        const base = id.replace(/\\/g, '/').split('/').pop();
        return MAP_CLUSTER.has(base);
      },
      output: {
        format: 'es',
        entryFileNames: 'ballgame-svelte.js',
        chunkFileNames: 'chunks/[name]-[hash].js',
      },
    },
  },
});
