// Svelte action: fire `handler` on a capture-phase pointerdown outside `node`. Replaces the ad-hoc
// document.addEventListener('pointerdown', …) menus/dropdowns used to wire by hand (e.g. closing the
// account menu).
//
// Usage: <div use:clickOutside={() => (open = false)}>
//    or: <div use:clickOutside={{ handler: () => (open = false), ignore: '#toggle-btn' }}>
// `ignore` (a selector string or an element) excludes the panel's own toggle button: otherwise clicking it
// while open would close here on pointerdown AND re-toggle on click, reopening it instead of closing.
export function clickOutside(node, param) {
  const parse = (p) => (typeof p === 'function' ? { handler: p, ignore: null } : (p || {}));
  let { handler, ignore } = parse(param);
  function inIgnore(target) {
    if (!ignore) return false;
    if (typeof ignore === 'string') return !!target.closest?.(ignore);
    return ignore === target || !!ignore.contains?.(target);
  }
  function onDown(e) { if (!node.contains(e.target) && !inIgnore(e.target)) handler?.(e); }
  document.addEventListener('pointerdown', onDown, true);
  return {
    update(p) { ({ handler, ignore } = parse(p)); },
    destroy() { document.removeEventListener('pointerdown', onDown, true); },
  };
}
