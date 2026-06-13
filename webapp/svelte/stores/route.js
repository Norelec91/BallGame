// Route store for the Svelte cutover. S.route stays the canonical current route (app-core's navigate()
// mutates it with the onboarding gate + navHistory); the <Router> renders the active screen from $route.
// navigate/navigateBack are reused from app-core (their DOM/register side-effects become inert once the
// vanilla shell is retired in the cutover).
import { sStore } from '../store.js';
import { navigate, navigateBack } from '../../lib/app-core.js';

export const route = sStore('route');
export const navParams = sStore('navParams');
export { navigate, navigateBack };
