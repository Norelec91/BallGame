'use strict';

/* Server-sent events: the EventSource lifecycle (connect + auto-reconnect) and the onSSEEvent
 * handler registry. Depends only on app-state (S/RT) and the API base. The app-side reactions the
 * event handlers trigger (DOM updates, mission refresh, ship-anim sync) are injected via setSseHooks
 * so this stays a leaf and avoids a circular import with app-core. The generic S/RT mutations stay
 * here; modules subscribe to events via onSSEEvent as before.
 */

import { S, RT, touch } from './app-state.js';
import { API } from './api.js';

let _sseRetryMs = 2000;
let _connectedOnce = false;   // the first connect is the boot load; only RE-connects need a catch-up resync

const _sseHandlers = {};
function onSSEEvent(event, fn) {
  if (!_sseHandlers[event]) _sseHandlers[event] = [];
  _sseHandlers[event].push(fn);
  // Return an unsubscribe so Svelte components can clean up in onDestroy.
  return () => { const a = _sseHandlers[event]; const i = a ? a.indexOf(fn) : -1; if (i >= 0) a.splice(i, 1); };
}

// Injected by app-core (setSseHooks): the imperative app reactions the handlers trigger.
const _hooks = {
  playUiSound: () => {},
  showTopAlert: () => {},
  syncShipTravelAnimation: (ship) => ship,
  anchorShipEnergy: () => {},
  updateStoredPlayer: () => {},
  onReconnect: () => {},
};
function setSseHooks(hooks) { Object.assign(_hooks, hooks); }

// SSE has no replay (no Last-Event-ID): any event sent while the stream was down or the tab was hidden is
// gone for good. So whenever the stream RE-connects or the tab regains focus, pull the authoritative
// snapshots back in — turning "missed event = stale until manual refresh" into a few-seconds self-heal.
function _triggerResync() {
  _hooks.onReconnect();                                          // refetch player / ship / notifications (app-core)
  (_sseHandlers['galaxy_updated'] || []).forEach((fn) => fn());  // resync the galaxy live-state (engine handler)
}

// Resync on tab focus (phone wake, tab switch), throttled so rapid focus flips don't spam the API; guarded
// on an active session + live stream.
if (typeof document !== 'undefined') {
  let _lastFocusResync = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !S.player || !RT.sseSource) return;
    if (Date.now() - _lastFocusResync < 10000) return;
    _lastFocusResync = Date.now();
    _triggerResync();
  });
}

// Close the stream cleanly when the page is being unloaded so Firefox doesn't log a (benign)
// "connection … was interrupted while the page was loading" notice for the in-flight EventSource.
// beforeunload fires earliest (best chance to close before the navigation-abort logs the notice);
// pagehide is the bfcache/mobile counterpart. Closing is idempotent so firing both is fine.
if (typeof addEventListener === 'function') {
  const _closeSSE = () => { if (RT.sseSource) { RT.sseSource.close(); RT.sseSource = null; } };
  addEventListener('beforeunload', _closeSSE);
  addEventListener('pagehide', _closeSSE);
}

function startSSE() {
  if (!S.player || RT.sseSource) return;
  const src = new EventSource(`${API}/players/${S.player.id}/notifications/stream?token=${encodeURIComponent(S.token)}`);
  RT.sseSource = src;
  src.onopen = () => {
    _sseRetryMs = 2000;
    if (_connectedOnce) _triggerResync();   // a RE-connect: catch up on whatever was missed while down
    _connectedOnce = true;
  };
  // Unnamed events: initial unread_count on connect
  src.onmessage = (e) => {
    const data = JSON.parse(e.data);
    if (data.unread_count !== undefined) { S.unreadCount = data.unread_count; }  // AppHeader bell reacts to S.unreadCount
  };
  // Named event: notification
  src.addEventListener('notification', (e) => {
    const data = JSON.parse(e.data);
    if (Array.isArray(data)) {
      S.notifications = [...data, ...S.notifications];   // reassign so the store/NotifList re-renders
      S.unreadCount += data.filter(n => !n.read).length;  // AppHeader bell reacts to S.unreadCount
      if (data.some(n => !n.silent)) _hooks.playUiSound('notification');
      data.filter(n => !n.silent).forEach(n => _hooks.showTopAlert('info', n.text, { silent: true }));
    }
  });
  // Named event: planet state change from tick / claim
  src.addEventListener('planet', (e) => {
    const data = JSON.parse(e.data);
    const idx = S.planets.findIndex(p => p.id === data.id);
    if (idx !== -1) { Object.assign(S.planets[idx], data); touch('planets'); }   // array elements aren't deep-reactive
    if (S.currentPlanet?.id === data.id) Object.assign(S.currentPlanet, data);   // currentPlanet is deep-reactive → auto-notifies
    (_sseHandlers['planet'] || []).forEach(fn => fn(data));
  });
  // Named event: ship state change from tick
  src.addEventListener('ship', (e) => {
    const data = JSON.parse(e.data);
    if (S.ship?.id === data.id) {
      S.ship = _hooks.syncShipTravelAnimation({ ...S.ship, ...data });
      _hooks.anchorShipEnergy();
      (_sseHandlers['ship'] || []).forEach(fn => fn(data));
    } else {
      (_sseHandlers['foreign_ship'] || []).forEach(fn => fn(data));
    }
  });
  // Named event: player profile state updated.
  src.addEventListener('player', (e) => {
    const data = JSON.parse(e.data);
    if (S.player?.id === data.id) _hooks.updateStoredPlayer(data);
    (_sseHandlers['player'] || []).forEach(fn => fn(data));
  });
  // Named event: new planets added to galaxy
  src.addEventListener('galaxy_updated', () => {
    (_sseHandlers['galaxy_updated'] || []).forEach(fn => fn());
  });
  // Named event: global Doronzo campaign state changed.
  src.addEventListener('doronzo_status', (e) => {
    const data = JSON.parse(e.data);
    S.doronzoStatus = data;
    (_sseHandlers['doronzo_status'] || []).forEach(fn => fn(data));
  });
  // Named event: incoming direct message
  src.addEventListener('chat', (e) => {
    const data = JSON.parse(e.data);
    (_sseHandlers['chat'] || []).forEach(fn => fn(data));
  });
  // Named event: incoming planet (public) chat message for a node the player is present at
  src.addEventListener('planet_chat', (e) => {
    const data = JSON.parse(e.data);
    (_sseHandlers['planet_chat'] || []).forEach(fn => fn(data));
  });
  src.onerror = () => {
    src.close();
    RT.sseSource = null;
    setTimeout(() => { _sseRetryMs = Math.min(_sseRetryMs * 2, 60000); startSSE(); }, _sseRetryMs);
  };
}

export { onSSEEvent, startSSE, setSseHooks };
