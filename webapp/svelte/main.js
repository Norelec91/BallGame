// Entry for the Svelte bundle (built by Vite to webapp/svelte-dist/ballgame-svelte.js and loaded by
// index.html). The vanilla app-core stays the engine (boot, auth, SSE, onboarding, routing); Svelte
// re-registers route handlers to render screens as components, and mounts persistent-chrome islands
// onto their host elements. State is shared via the externalized app-state.js. register() runs after
// the vanilla app-*.js scripts, so these handlers override the vanilla ones by load order.
import { mount } from 'svelte';
import { register } from '../app-core.js';
import { mountScreen } from './mount.js';
import AppHeader from './AppHeader.svelte';
import TopAlert from './TopAlert.svelte';
import NotifList from './NotifList.svelte';
import Forge from './Forge.svelte';
import Profile from './Profile.svelte';
import PlayerProfile from './PlayerProfile.svelte';
import MyPlanets from './MyPlanets.svelte';
import Login from './Login.svelte';
import Ship from './Ship.svelte';
import Planet from './Planet.svelte';
import AttackShip from './AttackShip.svelte';

// Full top bar (ship status + rankings/bell/account menu). Mounts into #top-bar, replacing the static
// buttons; app-boot's listeners and app-core's updateBell/updateAccountMenu land on removed elements.
const topBarHost = document.getElementById('top-bar');
if (topBarHost) {
  topBarHost.replaceChildren();
  mount(AppHeader, { target: topBarHost });
}

// Top alert host: render S.topAlert (set by app-core's showTopAlert) as a Svelte island.
const topAlertHost = document.getElementById('top-alert');
if (topAlertHost) {
  topAlertHost.replaceChildren();
  mount(TopAlert, { target: topAlertHost });
}

// Notifications list island (the drawer open/close stays vanilla for now).
const notifListHost = document.getElementById('notif-list');
if (notifListHost) {
  notifListHost.replaceChildren();
  mount(NotifList, { target: notifListHost });
}

// Screens ported to Svelte. _doNavigate() calls the registered fn; mountScreen renders the component
// into #main and tears it down on route change (mount.js).
register('forge', (params) => mountScreen(Forge, params || {}, 'forge'));
register('profile', (params) => mountScreen(Profile, params || {}, 'profile'));
register('player-profile', (params) => mountScreen(PlayerProfile, params || {}, 'player-profile'));
register('myplanets', (params) => mountScreen(MyPlanets, params || {}, 'myplanets'));
register('login', (params) => mountScreen(Login, params || {}, 'login'));
// Ship: own view, or read-only recon when navigated with { inspect }. mountScreen remounts on a new
// inspect target because the route stays 'ship' (no route-change teardown fires).
register('ship', (args) => mountScreen(Ship, { inspect: args?.inspect || null }, 'ship'));
register('planet', (args) => mountScreen(Planet, { planet: args?.planet || null }, 'planet'));
register('attack-ship', (args) => mountScreen(AttackShip, { planet: args?.planet || null }, 'attack-ship'));
