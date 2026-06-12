import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

// Builds the Svelte UI (webapp/svelte/*) into a single ES bundle served statically by FastAPI.
// The vanilla webapp modules (webapp/*.js — app-state, app-core, the leaf modules, the map/scene, …)
// are kept EXTERNAL so the bundle imports the SAME instances the vanilla app loads: one shared S/RT,
// one SSE handler registry (onSSEEvent), one api mutation queue. Only the Svelte runtime and the
// .svelte components (+ webapp/svelte/*.js) are bundled. The vanilla app is reused as the engine;
// Svelte re-registers route handlers to render screens.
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
        const p = id.replace(/\\/g, '/');
        return /\/webapp\/[^/]+\.js$/.test(p) && !p.includes('/webapp/svelte/');
      },
      output: {
        format: 'es',
        entryFileNames: 'ballgame-svelte.js',
        chunkFileNames: 'chunks/[name]-[hash].js',
      },
    },
  },
});
