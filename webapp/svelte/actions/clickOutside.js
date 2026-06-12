// Svelte action: fire `handler` on a capture-phase pointerdown outside `node`. Replaces the ad-hoc
// document.addEventListener('pointerdown', …) menus/dropdowns used to wire by hand (e.g. closing the
// account menu). Usage: <div use:clickOutside={() => (open = false)}>.
export function clickOutside(node, handler) {
  let fn = handler;
  function onDown(e) { if (!node.contains(e.target)) fn?.(e); }
  document.addEventListener('pointerdown', onDown, true);
  return {
    update(h) { fn = h; },
    destroy() { document.removeEventListener('pointerdown', onDown, true); },
  };
}
