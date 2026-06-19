// Svelte action: move the node to a top-level container (default document.body) so it escapes any
// ancestor stacking context / clipping. Used for HUD bits that must sit above everything and stay
// tappable even when their logical parent is a low z-index stacking context (e.g. #map-screen z:1).
export function portal(node, target = document.body) {
  target.appendChild(node);
  return {
    destroy() {
      if (node.parentNode) node.parentNode.removeChild(node);
    },
  };
}
