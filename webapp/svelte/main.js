// Entry for the app bundle (built by Vite to webapp/svelte-dist/ballgame-svelte.js, loaded by
// index.html). This bundle now contains the WHOLE app — the .svelte UI (incl. the map's declarative
// Map.svelte), the app-core engine, app-state (S/RT) and the leaf modules. The only loose .js left is
// the three.js stage cluster (galaxy-scene/controls + webgl-stage + planet-viewer + galaxy-layout),
// which Map.svelte / planet-canvas dynamic-import on demand. Since the whole app is bundled, the
// scene reads the engine straight from the bundle — no window.__ENGINE bridge anymore.
import { mount } from 'svelte';
import { S, loadGameConfig, afterLogin, navigate, playUiSound } from '../lib/app-core.js';
import { ensureEngine } from '../lib/game-engine.js';
import AppHeader from './AppHeader.svelte';
import TabBar from './TabBar.svelte';
import TopAlert from './TopAlert.svelte';
import NotificationsDrawer from './NotificationsDrawer.svelte';
import LeaderboardDrawer from './LeaderboardDrawer.svelte';
import ModalsHost from './ModalsHost.svelte';
import Router from './Router.svelte';

// Full top bar (ship status + rankings/bell/account menu). Mounts into #top-bar, replacing the static
// buttons; AppHeader owns the bell/account/sound state reactively (the old imperative DOM updaters are gone).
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

// Bottom tab bar buttons (into the existing #tab-bar nav, whose display is toggled by _doNavigate).
const tabBarHost = document.getElementById('tab-bar');
if (tabBarHost) {
  tabBarHost.replaceChildren();
  mount(TabBar, { target: tabBarHost });
}

// Overlay layer: the drawers + the store-driven modals mount into the static #svelte-overlays
// container and each component owns its own root (drawers toggle their own .open via class:open).
const overlays = document.getElementById('svelte-overlays');
if (overlays) {
  mount(NotificationsDrawer, { target: overlays });
  mount(LeaderboardDrawer, { target: overlays });
  mount(ModalsHost, { target: overlays });
}

// Screen Router: renders the active screen into #main from S.route (replaces the register()/_doNavigate
// render path + the mountScreen bridge). #main is the DOM overlay; the map galaxy / planet globe render
// on the WebGL stage behind it.
const mainHost = document.getElementById('main');
if (mainHost) {
  mainHost.replaceChildren();
  mount(Router, { target: mainHost });
}

// Boot (moved here from the retired app-boot.js): load game config, then resume the saved session or
// show the Login screen. Runs after the islands mount so the Router is ready to render the route.
(async function boot() {
  if (document.documentElement.classList.contains('desktop-blocked')) return;  // mobile-only hosts
  await loadGameConfig();
  if (S.token && S.player) {
    await afterLogin();
    ensureEngine().catch((e) => console.warn('engine boot:', e));  // bring up the persistent world
  } else {
    navigate('login');  // AppHeader reacts to S.player; no imperative account-menu update needed
  }
})();

// UI sounds: a single capture-phase click feedback layer (also from app-boot.js). Strong/danger
// actions get a richer cue; the sound/music menu buttons opt out (they toggle audio themselves).
document.addEventListener('click', (e) => {
  const btn = e.target.closest('button, [role="button"]');
  if (!btn || btn.disabled || btn.getAttribute('aria-disabled') === 'true') return;
  if (btn.id === 'sound-menu-btn' || btn.id === 'music-menu-btn' || btn.id === 'next-music-btn') return;
  const strongAction = btn.matches('.btn-primary, #ship-upgrade, .module-upgrade, #claim-btn, #empty-move-btn, #profile-save, #do-login, #do-register');
  const dangerAction = btn.matches('.btn-danger');
  playUiSound(dangerAction ? 'conquest' : strongAction ? 'confirm' : 'click');
}, true);
