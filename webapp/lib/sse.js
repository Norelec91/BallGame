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
let _reconnectTimer = null;
let _stallTimer = null;
let _lastResync = 0;
// The server pings every ~30s; if we hear nothing (no event, no ping) for well past that, the stream is
// silently dead (proxy/mobile half-open) and never fired onerror — force a reconnect.
const SSE_STALL_MS = 75000;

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
// Throttled here so a reconnect storm / focus flapping can't spam the API.
function _triggerResync() {
  if (Date.now() - _lastResync < 5000) return;
  _lastResync = Date.now();
  _hooks.onReconnect();                                          // refetch player / ship / notifications (app-core)
  (_sseHandlers['galaxy_updated'] || []).forEach((fn) => fn());  // resync the galaxy live-state (engine handler)
}

// Resync on tab focus (phone wake, tab switch); guarded on an active session + live stream (throttle is in
// _triggerResync).
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && S.player && RT.sseSource) _triggerResync();
  });
}

// Stall watchdog: reset on every server ping/open; if it ever fires, the connection went silent — reconnect.
function _resetStallTimer() {
  if (_stallTimer) clearTimeout(_stallTimer);
  _stallTimer = setTimeout(() => { _stallTimer = null; _reconnect(); }, SSE_STALL_MS);
}

// Single reconnect path (shared by onerror and the stall watchdog): drop the current stream and re-open
// after a backoff. Idempotent — a second call while one is pending is a no-op.
function _reconnect() {
  if (_reconnectTimer) return;
  if (RT.sseSource) { RT.sseSource.close(); RT.sseSource = null; }
  if (_stallTimer) { clearTimeout(_stallTimer); _stallTimer = null; }
  _reconnectTimer = setTimeout(() => {
    _reconnectTimer = null;
    _sseRetryMs = Math.min(_sseRetryMs * 2, 60000);
    startSSE();
  }, _sseRetryMs);
}

// Full teardown (logout / session end): cancel timers, close the stream, and reset the connect state so the
// next login's first connect isn't mistaken for a reconnect (which would fire a spurious resync).
function stopSSE() {
  if (_reconnectTimer) { clearTimeout(_reconnectTimer); _reconnectTimer = null; }
  if (_stallTimer) { clearTimeout(_stallTimer); _stallTimer = null; }
  if (RT.sseSource) { RT.sseSource.close(); RT.sseSource = null; }
  _connectedOnce = false;
  _sseRetryMs = 2000;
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

// Parse-and-dispatch wrapper for named SSE events: one JSON.parse + try/catch in one place, so a malformed
// frame is skipped instead of throwing in the handler and the handlers drop their repeated parse boilerplate.
function _on(src, type, fn) {
  src.addEventListener(type, (e) => {
    let data = null;
    if (e.data) { try { data = JSON.parse(e.data); } catch { return; } }
    fn(data);
  });
}

function startSSE() {
  if (!S.player || RT.sseSource) return;
  const src = new EventSource(`${API}/players/${S.player.id}/notifications/stream?token=${encodeURIComponent(S.token)}`);
  RT.sseSource = src;
  src.onopen = () => {
    _sseRetryMs = 2000;
    _resetStallTimer();
    if (_connectedOnce) _triggerResync();   // a RE-connect: catch up on whatever was missed while down
    _connectedOnce = true;
  };
  // Server liveness ping (~30s): resets the stall watchdog. A gap with no ping means a dead connection.
  src.addEventListener('ping', () => _resetStallTimer());
  // Unnamed events: initial unread_count on connect
  src.onmessage = (e) => {
    let data; try { data = JSON.parse(e.data); } catch { return; }
    if (data.unread_count !== undefined) { S.unreadCount = data.unread_count; }  // AppHeader bell reacts to S.unreadCount
  };
  // Named event: notification
  _on(src, 'notification', (data) => {
    if (Array.isArray(data)) {
      S.notifications = [...data, ...S.notifications];   // reassign so the store/NotifList re-renders
      S.unreadCount += data.filter(n => !n.read).length;  // AppHeader bell reacts to S.unreadCount
      if (data.some(n => !n.silent)) _hooks.playUiSound('notification');
      data.filter(n => !n.silent).forEach(n => _hooks.showTopAlert('info', n.text, { silent: true }));
    }
  });
  // Named event: planet state change from tick / claim
  _on(src, 'planet', (data) => {
    const idx = S.planets.findIndex(p => p.id === data.id);
    if (idx !== -1) { Object.assign(S.planets[idx], data); touch('planets'); }   // array elements aren't deep-reactive
    if (S.currentPlanet?.id === data.id) Object.assign(S.currentPlanet, data);   // currentPlanet is deep-reactive → auto-notifies
    (_sseHandlers['planet'] || []).forEach(fn => fn(data));
  });
  // Named event: ship state change from tick
  _on(src, 'ship', (data) => {
    if (S.ship?.id === data.id) {
      S.ship = _hooks.syncShipTravelAnimation({ ...S.ship, ...data });
      _hooks.anchorShipEnergy();
      (_sseHandlers['ship'] || []).forEach(fn => fn(data));
    } else {
      (_sseHandlers['foreign_ship'] || []).forEach(fn => fn(data));
    }
  });
  // Named event: player profile state updated.
  _on(src, 'player', (data) => {
    if (S.player?.id === data.id) _hooks.updateStoredPlayer(data);
    (_sseHandlers['player'] || []).forEach(fn => fn(data));
  });
  // Named event: new planets added to galaxy (no payload)
  src.addEventListener('galaxy_updated', () => {
    (_sseHandlers['galaxy_updated'] || []).forEach(fn => fn());
  });
  // Named event: incoming direct message
  _on(src, 'chat', (data) => {
    (_sseHandlers['chat'] || []).forEach(fn => fn(data));
  });
  // Named event: incoming planet (public) chat message for a node the player is present at
  _on(src, 'planet_chat', (data) => {
    (_sseHandlers['planet_chat'] || []).forEach(fn => fn(data));
  });
  // Named event: a faction invite addressed to this player (drives the accept/decline modal)
  _on(src, 'faction_invite', (data) => {
    (_sseHandlers['faction_invite'] || []).forEach(fn => fn(data));
  });
  // Named event: a chat account asked to link to this player (drives the confirm/decline modal)
  _on(src, 'chat_link_request', (data) => {
    (_sseHandlers['chat_link_request'] || []).forEach(fn => fn(data));
  });
  // Named event: incoming faction (members-only) chat message
  _on(src, 'faction_chat', (data) => {
    (_sseHandlers['faction_chat'] || []).forEach(fn => fn(data));
  });
  src.onerror = () => { _reconnect(); };
}

export { onSSEEvent, startSSE, stopSSE, setSseHooks };
