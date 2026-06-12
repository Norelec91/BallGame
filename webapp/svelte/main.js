// Entry for the Svelte bundle (built by Vite to webapp/svelte-dist/ballgame-svelte.js, loaded by
// index.html). The vanilla app-core stays the engine (boot, auth, SSE, onboarding gating, navigate
// state); Svelte renders the UI: the screen Router (mounted into #main) renders the active screen
// reactively from S.route/S.navSeq, and the chrome (AppHeader / TopAlert / NotifList) mounts as
// islands onto their host elements. State is shared via the externalized app-state.js.
import { mount } from 'svelte';
import AppHeader from './AppHeader.svelte';
import TabBar from './TabBar.svelte';
import TopAlert from './TopAlert.svelte';
import NotificationsDrawer from './NotificationsDrawer.svelte';
import LeaderboardDrawer from './LeaderboardDrawer.svelte';
import ModalsHost from './ModalsHost.svelte';
import Router from './Router.svelte';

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

// Bottom tab bar buttons (into the existing #tab-bar nav, whose display is toggled by _doNavigate).
const tabBarHost = document.getElementById('tab-bar');
if (tabBarHost) {
  tabBarHost.replaceChildren();
  mount(TabBar, { target: tabBarHost });
}

// Notifications drawer (full): renders backdrop + panel + list, and toggles #notif-drawer's .open
// class from S.notifOpen (the host is passed in so the component can drive that class).
const notifDrawerHost = document.getElementById('notif-drawer');
if (notifDrawerHost) {
  notifDrawerHost.replaceChildren();
  mount(NotificationsDrawer, { target: notifDrawerHost, props: { host: notifDrawerHost } });
}

// Rankings drawer (toggles #leaderboard-drawer's .open from S.leaderboardOpen).
const leaderboardHost = document.getElementById('leaderboard-drawer');
if (leaderboardHost) {
  leaderboardHost.replaceChildren();
  mount(LeaderboardDrawer, { target: leaderboardHost, props: { host: leaderboardHost } });
}

// Global store-driven modals (combat preview/result) in their own body-level host.
const modalsHost = document.createElement('div');
modalsHost.id = 'svelte-modals';
document.body.appendChild(modalsHost);
mount(ModalsHost, { target: modalsHost });

// Screen Router: renders the active screen into #main from S.route (replaces the register()/_doNavigate
// render path + the mountScreen bridge). #main is the DOM overlay; the map galaxy / planet globe render
// on the WebGL stage behind it.
const mainHost = document.getElementById('main');
if (mainHost) {
  mainHost.replaceChildren();
  mount(Router, { target: mainHost });
}
