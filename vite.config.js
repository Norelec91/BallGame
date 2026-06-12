import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

// Builds the whole app into one ES bundle (ballgame-svelte.js) served statically by FastAPI. Everything
// — the .svelte UI, the app-core engine, app-state (S/RT), the leaf modules, app-myplanets — is BUNDLED.
// The only files kept EXTERNAL (loose .js, loaded at runtime) are the three.js stage cluster below: the
// UI rides on top of that persistent WebGL stage. app-map (the lone cluster file that needs the engine)
// reads it from the window.__ENGINE bridge main.js sets, and is loaded by dynamic import so the bridge
// is ready first. `three` stays external (resolved by the index.html import map).
const MAP_CLUSTER = new Set([
  'app-map.js', 'galaxy-scene.js', 'galaxy-controls.js', 'webgl-stage.js', 'planet-viewer.js', 'galaxy-layout.js',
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
