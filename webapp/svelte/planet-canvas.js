// Persistent WebGL planet-viewer canvas, shared across Planet-screen mounts so the three.js context
// (planet-viewer.js exposes window.initPlanetViewer/updatePlanetViewer/pause/resume) survives route
// changes. Ported from the canvas-parking logic in app-planet.js, minus its main().innerHTML
// monkey-patch: the Svelte Planet component parks the canvas deterministically in onDestroy, and the
// MutationObserver below is the safety net for any other path that detaches it.
const canvas = document.createElement('canvas');
canvas.id = 'planet-canvas';

const holder = document.createElement('div');
holder.id = 'planet-canvas-holder';
holder.style.cssText = 'position:fixed;top:-9999px;left:-9999px;visibility:hidden;pointer-events:none';
document.body.appendChild(holder);
holder.appendChild(canvas);

// Re-park the canvas the instant it leaves the DOM for any reason, keeping the WebGL context alive.
new MutationObserver(() => {
  if (!canvas.isConnected) { window.pausePlanetViewer?.(); holder.appendChild(canvas); }
}).observe(document.body, { childList: true, subtree: true });

let viewerPlanetId = null;

// Attach the live canvas into a planet-viewer slot and init/update the scene for planet p.
export function attachPlanetCanvas(slot, p) {
  if (!slot || !window.initPlanetViewer) return;
  slot.appendChild(canvas);
  window.resumePlanetViewer?.();
  const params = {
    planetId: p.id, atmosphere: p.atmosphere, temperature: p.temperature,
    grass: p.grass || 0, plants: p.plants || 0, trees: p.trees || 0,
    hue: p.hue ?? null, hue2: p.hue2 ?? null, hue3: p.hue3 ?? null,
  };
  if (viewerPlanetId === null) window.initPlanetViewer(canvas, params);
  else if (viewerPlanetId !== p.id) window.updatePlanetViewer(params);
  viewerPlanetId = p.id;
}

// Update the scene in place (climate/vegetation changed) without re-init.
export function updatePlanetCanvas(params) { window.updatePlanetViewer?.(params); }

// Park the canvas off-screen (pauses rendering) — called from the component's onDestroy.
export function parkPlanetCanvas() { window.pausePlanetViewer?.(); holder.appendChild(canvas); }
