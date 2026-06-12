import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

// Builds the Svelte islands (webapp/svelte/*) into a single ES bundle served statically by FastAPI.
// app-state.js is kept EXTERNAL so the bundle imports the same shared S/RT instance the vanilla app
// loads (no duplicated state); pure leaf modules (format/game-time/projection) are bundled in.
export default defineConfig({
  plugins: [svelte({ emitCss: false })],   // inject component CSS via JS (no extra stylesheet)
  build: {
    outDir: 'webapp/svelte-dist',
    emptyOutDir: true,
    target: 'es2020',
    minify: true,
    rollupOptions: {
      input: 'webapp/svelte/main.js',
      external: (id) => id.replace(/\\/g, '/').endsWith('/app-state.js'),
      output: {
        format: 'es',
        entryFileNames: 'ballgame-svelte.js',
        chunkFileNames: 'chunks/[name]-[hash].js',
      },
    },
  },
});
