// Onboarding store. Derives the reactive focus/lock state from S.missionObjective + the current route,
// replacing app-core's DOM-walkers (applyOnboardingFocus / applyOnboardingControlLocks), which fight
// Svelte's re-renders. The in-screen controls carry a `use:onbFocus` action (re-applied by Svelte on
// every re-render); a central subscription toggles body.onboarding-focus-active; the click-lock is now
// pure CSS (dimmed controls get pointer-events:none). The galaxy map keeps its own marker/Move-button
// focus in Map.svelte's render loop, so this store defers the map screen to it.
import { derived } from 'svelte/store';
import { sStore } from '../store.js';
import { onboardingIsComplete } from '../lib/app-core.js';

export const missionObjective = sStore('missionObjective');
const route = sStore('route');

// An onboarding beat is the scripted first-objective only (its step is "n/4").
const isOnboardingObjective = (o) => !!(o && typeof o.step === 'string' && o.step.endsWith('/4'));

// focusKey identifies the control the player should use next. On the wrong screen it points to the tab
// to navigate to (`tab:<route>`); on the right screen it points to the specific control, matching the
// keys the screens pass to use:onbFocus. The map case has no Svelte control (Map.svelte owns its marker),
// so focusKey stays `map` and the controller leaves the map screen's body class to Map.svelte.
function compute($obj, $route) {
  if (!isOnboardingObjective($obj) || $route === 'login') {
    return { active: false, focusKey: null, targetRoute: null, wrongScreen: false };
  }
  const [kind, arg1, arg2] = String($obj.action || '').split(':');
  const targetRoute = kind === 'map' ? 'map' : kind === 'ship' ? 'ship' : 'planet';
  const wrongScreen = $route !== targetRoute;
  let focusKey = null;
  if (wrongScreen) focusKey = `tab:${targetRoute}`;
  else if (kind === 'terraform') focusKey = `terraform:${arg1}:${arg2 === 'increase' ? '1' : '0'}`;
  else if (kind === 'bio') focusKey = arg1 ? `bio:${arg1}` : 'bio';
  else if (kind === 'claim') focusKey = 'claim';
  else if (kind === 'load-balls' || kind === 'wait-harvest') focusKey = 'deposit';
  else if (kind === 'ship') focusKey = 'ship-energy';
  else if (kind === 'map') focusKey = 'map';
  return { active: true, kind, focusKey, targetRoute, wrongScreen };
}

export const onb = derived([missionObjective, route], ([$obj, $route]) => compute($obj, $route));
export { onboardingIsComplete };
