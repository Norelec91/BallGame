// Reactive onboarding focus — the Svelte-native replacement for app-core's applyOnboardingFocus /
// applyOnboardingControlLocks DOM-walkers. A control opts in with `use:onbFocus={key}`; because Svelte
// re-runs an action when it recreates its element, the `.onboarding-focus-target` highlight re-applies
// automatically on every re-render (the bug the old MutationObserver hack papered over). The body-level
// `onboarding-focus-active` class is owned centrally here (one `onb` subscription); the click-lock is
// pure CSS (dimmed controls get pointer-events:none in style.css). The galaxy map keeps its own marker /
// Move-button focus in Map.svelte's render loop, so the controller defers the map screen to it.
import { onb } from '../stores/onboarding.js';

const FOCUS_CLASS = 'onboarding-focus-target';
const TAB_CLASS = 'onboarding-tab-target';
const CONTEXT_CLASS = 'onboarding-focus-context';
const SHELL_SELECTOR =
  '.terraform-preview-row,.bio-health-step,.inventory-item-row,.vitals-hold-card,.vitals-step,.map-target-card,.map-target-row,.section,.tab-bar';

// ── central body-class controller ──────────────────────────────────────────
// onboarding-focus-active drives the dim+lock CSS. Map.svelte owns the body class while on a targeted map
// beat (it positions the marker each frame), so defer the map screen to it and never fight it here.
onb.subscribe(($onb) => {
  const deferToMap = $onb.targetRoute === 'map' && !$onb.wrongScreen;
  if ($onb.active && !deferToMap) {
    document.body.classList.add('onboarding-focus-active');
    document.body.dataset.onboardingFocus = $onb.kind || 'action';
  } else if (!deferToMap) {
    document.body.classList.remove('onboarding-focus-active');
    delete document.body.dataset.onboardingFocus;
  }
});

// ── per-control focus action ────────────────────────────────────────────────
let _lastScrollKey = '';
function targetComfortablyVisible(node) {
  const scrollParent = node.closest('.rts-modal-body') || document.getElementById('main');
  const parentRect = scrollParent?.getBoundingClientRect();
  const rect = node.getBoundingClientRect();
  if (!parentRect || rect.width <= 0 || rect.height <= 0) return true;
  const margin = Math.min(72, Math.max(24, parentRect.height * 0.14));
  return rect.top >= parentRect.top + margin && rect.bottom <= parentRect.bottom - margin;
}
function maybeAutoScroll(node, key) {
  if (node.closest('#tab-bar,#top-bar,#notif-drawer,#map-screen')) return;
  if (_lastScrollKey === key) return;
  if (targetComfortablyVisible(node)) return;
  _lastScrollKey = key;
  const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  requestAnimationFrame(() => {
    node.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center', inline: 'nearest' });
  });
}

export function onbFocus(node, key) {
  let shell = null;
  function apply(active) {
    if (active) {
      node.classList.add(FOCUS_CLASS);
      if (node.closest('#tab-bar')) node.classList.add(TAB_CLASS);
      node.setAttribute('data-onboarding-focus', '1');
      shell = node.closest(SHELL_SELECTOR);
      if (shell && shell !== node) shell.classList.add(CONTEXT_CLASS);
      maybeAutoScroll(node, `${key}`);
    } else {
      node.classList.remove(FOCUS_CLASS, TAB_CLASS);
      node.removeAttribute('data-onboarding-focus');
      if (shell) { shell.classList.remove(CONTEXT_CLASS); shell = null; }
    }
  }
  let current = key;
  let latest = null;
  const unsubscribe = onb.subscribe(($onb) => { latest = $onb; apply(!!current && $onb.focusKey === current); });
  return {
    update(next) { current = next; apply(!!current && latest?.focusKey === current); },
    destroy() { unsubscribe(); apply(false); },
  };
}
