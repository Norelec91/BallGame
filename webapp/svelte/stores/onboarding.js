// Onboarding store. Bridges S.missionObjective and re-exports onboardingIsComplete. Phase E extends
// this with the derived { active, step, focusKey, blockedRoutes } used by the reactive focus/lock
// actions (use:onbFocus / use:onbLock) that replace app-core's DOM-walking applyOnboardingFocus /
// applyOnboardingControlLocks.
import { sStore } from '../store.js';
import { onboardingIsComplete } from '../../app-core.js';

export const missionObjective = sStore('missionObjective');
export { onboardingIsComplete };
