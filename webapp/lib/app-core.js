/* Ball Game Mobile SPA */

// ── State / leaf modules ──────────────────────────────────────────────────────
// Shared global state lives in app-state.js (native Svelte stores under the hood). `S` is the reactive
// state facade the engine reads/writes; `RT` holds non-reactive runtime handles (streams, timers, abort,
// animation).
import { S, RT } from './app-state.js';
// Pure, DOM-free projections of time-accrued state (energy/ball production).
import { shipEnergyRatePerSec, projectShipEnergy } from './projection.js';
// Pure formatting/util helpers (leaf module).
import { fmtNumber, formatLoot, ts, eta, clamp01, sleep, esc, spinner } from './format.js';
// Time + ship travel-animation helpers (leaf module; depends only on app-state).
import {
  serverNowEpoch, shipEtaSecs, shipAtDestination, shipVisuallyArrived, shipVisuallyTraveling,
  shipAtNode, shipAtPlanet, createTravelAnim, activeTravelAnim, travelAnimComplete,
} from './game-time.js';
// API client (fetch wrapper, token renewal, clock sync, mutation dedup) — leaf module.
import { API, api, errorMessage, isNetworkError, setApiHooks } from './api.js';
// SSE lifecycle + onSSEEvent registry (leaf module; app reactions injected below).
import { onSSEEvent, startSSE, setSseHooks } from './sse.js';
// Player/owner colour palette (leaf module).
import { PLAYER_COLORS, noteOwnerColors, playerColor } from './palette.js';
// Audio (UI sounds + ambient music) — leaf module; pref persistence injected below.
import {
  playUiSound, stopMusic, startGameMusic,
  toggleSound, toggleMusic, setAudioHooks,
} from './audio.js';
// Static game enums (biosphere types, ship module slots) — leaf module.
import {
  BIO_TYPES, BIO_TYPE_LABELS, BIO_TYPE_OPTIONS, SHIP_SLOTS, SHIP_SLOT_LABELS, SHIP_SLOT_OPTIONS,
} from './game-enums.js';
// Pure ball-resource helpers — leaf module.
import { ballColorName, ballQty, ballItemId, ballEtaToAfford } from './ball-utils.js';
// Inventory / ball display (HTML string builders) — leaf module.
import { ballColorSwatch, ballColorEmoji, BALL_COLORS, inventoryItemBallColor, renderInventoryItemName } from './inventory-format.js';
// Combat-stance labels (the combat-preview modal labels the ship's stance) — leaf module. The stance
// button + toggle now live in ui/StanceButton.svelte, which imports the rest of the model directly.
import { DEFAULT_STANCE, STANCE_LABELS } from './stance.js';
// Onboarding objective model — tuning constants + pure climate/biosphere step helpers — leaf module.
import {
  firstObjectiveState, setObjectiveHooks,
  onboardingStep, onboardingRouteForAction,
} from './onboarding-objectives.js';
// Combat-preview math (Monte-Carlo win chance + effective/garrison stats) — pure leaf module.
import { shipCombatPreviewStats, planetGarrisonStats, attackSuccessPreview } from './combat-preview.js';
// Onboarding beat-modal flow (the climate/bio/harvest/claim teaching modals + first-voyage finale) —
// leaf module; its localStorage/GAME couplings are injected via setOnboardingFlowHooks below.
import {
  setOnboardingFlowHooks, maybeCelebrateOnboardingComplete, closeOnboardingViewModalsOutsideRoute,
  queueOnboardingModalAfterGesture,
} from './onboarding-flow.js';

// Wire the leaf modules' app couplings (injected so api.js/sse.js/audio.js stay DOM-free leaves).
setApiHooks({ onUnauthorized: () => logout(), persistToken: (t) => safeSetItem('auth_token', t) });
setSseHooks({
  playUiSound, showTopAlert, refreshMissionObjective,
  syncShipTravelAnimation, anchorShipEnergy, updateStoredPlayer, onboardingIsComplete,
});
setAudioHooks({ persistPref: (k, v) => safeSetItem(k, v) });
setObjectiveHooks({ getGame: () => GAME, onboardingFlags, firstVoyageDestination });
setOnboardingFlowHooks({ persist: (k, v) => safeSetItem(k, v), getGame: () => GAME });

// ── Safe storage ────────────────────────────────────────────────────────────────
// localStorage writes can throw QuotaExceededError when storage is full or blocked
// (notably iOS Safari private browsing, where the quota is 0). Swallow the failure
// so the in-memory session keeps working, and warn the player once with a clear
// message instead of leaking the browser's cryptic "The quota has been exceeded.".
let _storageWarned = false;
function safeSetItem(key, value) {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (e) {
    console.warn('localStorage write failed:', key, e);
    if (!_storageWarned) {
      _storageWarned = true;
      showTopAlert('info', "Browser storage is full or blocked (private browsing?). Your session won't be remembered.");
    }
    return false;
  }
}

// ── Game constants ────────────────────────────────────────────────────────────
// BIO_TYPES/LABELS/OPTIONS and SHIP_SLOTS/LABELS/OPTIONS moved to game-enums.js (imported above).
// FIRST_OBJECTIVE_* constants moved to onboarding-objectives.js (imported above).
// PLAYER_COLORS, noteOwnerColors, playerColor moved to palette.js (imported above).

// Cost/balance constants. The backend (game/constants.py) is the source of truth
// and serves these via GET /config/game-constants; loadGameConfig() fetches them
// at boot. The values below are fallback defaults used before that fetch resolves
// (or offline). Keys must match the backend names — the server's startup check
// compares this object against game/constants.py and warns on any drift.
const GAME = {
  TERRAFORM_ENERGY_COST: 10,
  BIO_ENERGY_COST: 100,
  CLAIM_RED_BALL_COST: 3_600,
  CRAFT_RED_PER_BONUS: 3_600,
  CRAFT_RED_FACTOR: 1.5,
  CRAFT_YELLOW_PER_BONUS: 5_400,
  CRAFT_ORANGE_PER_BONUS: 8_100,
  CRAFT_BLUE_PER_BONUS: 12_150,
  CRAFT_GREEN_PER_BONUS: 18_225,
  MAX_MODULE_BONUS: 6,
  MAX_MODULE_TOTAL_BALLS: 80_000,
  MAX_MODULE_EXCEPTIONAL_BALLS: 140_000,
  EXCEPTIONAL_CHANCE: 0.20,
  MODULE_GREEN_MULTIPLIER_PER_BONUS: 0.15,
  MODULE_BLUE_OVERCLOCK_PER_BONUS: 0.20,
  OVERVOLT_OUTPUT_BONUS: 0.50,
  OVERVOLT_STRAIN_PER_BONUS: 2,
  SHIP_GENERATOR_ENERGY_PER_BONUS: 10,
  NOVICE_ASCENSION_THRESHOLD: 25,
};

// Pull the authoritative cost constants from the backend so UI labels always
// match what the server charges. Failures keep the fallback defaults above.
async function loadGameConfig() {
  try {
    const data = await api('GET', '/config/game-constants');
    if (data && typeof data === 'object') Object.assign(GAME, data);
  } catch (e) {
    console.warn('loadGameConfig failed; using fallback constants', e);
  }
}
function rtsIcon(name, cls = '') { return `<svg class="rts-icon ${cls}" aria-hidden="true"><use href="#rts-${name}"></use></svg>`; }
// ballColorSwatch, ballColorEmoji, BALL_COLORS, inventoryItemBallColor, renderInventoryItemName
// moved to inventory-format.js (imported above).
const SHIP_ARRIVAL_POLL_ATTEMPTS = 8;
const TOP_ALERT_DURATION_MS = 5000;


// ── Audio (UI sounds + ambient music) moved to audio.js — imported + wired below ──

// ── Helpers ───────────────────────────────────────────────────────────────────
// isNetworkError, errorMessage, _rawApi, api and the mutation dedup/serialization moved to
// api.js (imported above); its 401/token couplings are wired via setApiHooks at init.

// serverNowEpoch, shipEtaSecs moved to game-time.js (imported above).
// fmtNumber, formatLoot, ts, eta, clamp01, sleep moved to format.js (imported above).

async function refreshShipArrival() {
  return refreshShipUntil(ship => !ship || shipVisuallyArrived(ship));
}

async function refreshShipHop(previousShip) {
  const previousNodeId = previousShip?.current_node_id ?? null;
  const previousArrival = previousShip?.arrival_epoch_seconds ?? 0;
  return refreshShipUntil(ship =>
    !ship ||
    shipVisuallyArrived(ship) ||
    ship.current_node_id !== previousNodeId ||
    ship.arrival_epoch_seconds !== previousArrival
  );
}

async function refreshShipUntil(done) {
  for (let attempt = 0; attempt < SHIP_ARRIVAL_POLL_ATTEMPTS; attempt += 1) {
    await loadShip();
    const orbitPlanet = await getShipOrbitPlanet(S.ship);
    if (done(S.ship, orbitPlanet)) return orbitPlanet;
    await sleep(1000);
  }
  return null;
}

// shipAtDestination, shipVisuallyArrived, shipVisuallyTraveling, shipAtNode, shipAtPlanet,
// createTravelAnim, activeTravelAnim, travelAnimComplete moved to game-time.js (imported above).

function startEtaTimer(arrivalEpoch) {
  if (RT.etaInterval) clearInterval(RT.etaInterval);
  RT.etaInterval = setInterval(async () => {
    const etaEl = document.getElementById('eta-value');
    if (!etaEl) { clearInterval(RT.etaInterval); RT.etaInterval = null; return; }
    if (S.ship && S.ship.paused_epoch_seconds) { etaEl.textContent = 'Stranded'; return; }
    const secs = arrivalEpoch - serverNowEpoch();
    etaEl.textContent = secs > 0 ? eta(secs) : 'Arrived';
    if (secs <= 0) {
      clearInterval(RT.etaInterval);
      RT.etaInterval = null;
      const orbitPlanet = await refreshShipArrival();
      if (S.route === 'planet') navigate('planet', { planet: orbitPlanet || S.currentPlanet });
      else if (S.route === 'ship') navigate('ship');
    }
  }, 1000);
}

function shipDestName(ship) {
  if (!ship) return '';
  return ship.destination_node?.name || ship.dest_node?.name || ship.destination?.name || ship.dest_name || '';
}
function ownerName(entity) {
  if (!entity?.owner_id) return null;
  if (entity.owner_id === S.player?.id) return S.player?.username || 'Yours';
  return entity.owner?.username || 'Unknown';
}
function ownerLabel(entity) {
  if (!entity?.owner_id) return `${rtsIcon('planet', 'icon-muted')} Unclaimed`;
  const name = ownerName(entity);
  return esc(name);
}
function row(label, value) {
  return `<div class="row"><span class="label">${label}</span><span class="value">${value}</span></div>`;
}

function etaRow(secs) {
  return row('ETA', `<span id="eta-value">${eta(secs)}</span>`);
}

function capitalBadge(full = true) {
  return `<span class="capital-badge">${rtsIcon('capital')} ${full ? 'Capital' : ''}</span>`;
}

async function withBtn(btn, fn) {
  if (btn) btn.disabled = true;
  try {
    await fn();
  } catch (e) {
    showTopAlert('err', errorMessage(e));
  } finally {
    if (btn) btn.disabled = false;
  }
}
// Player colors: each player renders in one of the twelve player colors (PLAYER_COLORS). A player
// who picked a color in their profile (color_index, a 1-based palette index) uses that; everyone
// else falls back to a deterministic rotation keyed by player id. Real players (positive ids) walk
// the palette from the FRONT (id 1 -> color 1 Blue, id 2 -> color 2 Red, ...); NPC players (negative
// ids) walk it from the BACK, so -1 -> color 12 (last), -2 -> color 11, -3 -> color 10, ... This
// keeps NPCs visually clear of the early commanders. Both directions wrap, so the palette repeats
// once there are more than twelve of either; a player always renders in the same color. No hue is
// reserved: route preview and on-path highlights are drawn in the player's own color (see
// galaxy-scene.js), so player colors no longer compete with the UI accent/warn.
//
// Chosen colors aren't known up front; they're learned from owner data (planet.owner.color_index
// and the current player) via noteOwnerColors() into _playerColorOverrides, then matched here. An
// owner whose chosen color hasn't been seen yet falls back to rotation until one of their planets
// (or their own profile) is loaded.
// (palette helpers moved to palette.js — see import above)
function el(id) { return document.getElementById(id); }
function main() { return el('main'); }


// Stance model (DEFAULT_STANCE/STANCE_LABELS/STANCE_BONUS_LABELS/STANCE_ORDER/nextStance) lives in
// stance.js. The button is now ui/StanceButton.svelte (reactive on $ship), which replaced both the
// stanceButtonHtml() string and the wireStanceButton() DOM/api wiring that used to live here.

// Garrison HP constants + stats (planetGarrisonStats) moved to combat-preview.js (imported above).

// esc, spinner moved to format.js (imported above).

function alert_(type, msg) {
  const icons = { err: 'warn', ok: 'ok', info: 'info' };
  return `<div class="alert alert-${type}">${rtsIcon(icons[type] || 'info')} <span>${esc(msg)}</span></div>`;
}

let _alertTimer = null;
let _alertKey = 0;

// The top alert is rendered by TopAlert.svelte from S.topAlert (swipe-to-dismiss and the fade live in
// the component now); showTopAlert just pushes the alert, plays the sound, and schedules auto-dismiss.
function clearTopAlert() {
  if (_alertTimer) { clearTimeout(_alertTimer); _alertTimer = null; }
  S.topAlert = null;
}

function showTopAlert(type, msg, opts = {}) {
  if (_alertTimer) { clearTimeout(_alertTimer); _alertTimer = null; }
  S.topAlert = { type, msg, key: ++_alertKey };
  if (!opts.silent) playUiSound(type === 'err' ? 'deny' : type === 'ok' ? 'confirm' : 'notification');
  _alertTimer = setTimeout(clearTopAlert, TOP_ALERT_DURATION_MS);
}

function saveAuth(player, token) {
  S.token = token;
  S.player = player;
  safeSetItem('auth_token', token);
  safeSetItem('player', JSON.stringify(player));
}

function updateStoredPlayer(data) {
  if (!S.player || !data || S.player.id !== data.id) return;
  Object.assign(S.player, data);
  safeSetItem('player', JSON.stringify(S.player));
  S.player = S.player;  // re-emit: Object.assign is a nested mutation, so re-set so $player subscribers (AppHeader) refresh
}

async function refreshCurrentPlayer() {
  if (!S.token || !S.player?.id) return null;
  const player = await api('GET', '/auth/me');
  saveAuth(player, S.token);
  return player;
}

function logout() {
  stopMusic();
  S.token = null;
  S.player = null;
  S.ship = null;
  S.missionObjective = null;
  S.missionTargetPlanet = null;
  S.mapCamera = null;  // don't carry the previous account's map framing into the next login
  localStorage.removeItem('auth_token');
  localStorage.removeItem('player');
  if (RT.sseSource) { RT.sseSource.close(); RT.sseSource = null; }
  el('tab-bar').style.display = 'none';
  navigate('login');
}

// updateAccountMenu / updateHeaderControls / closeAccountMenu removed: the account menu, bell and
// sound/music controls are now owned reactively by AppHeader.svelte (from $player/$unreadCount/
// $soundEnabled/$musicEnabled). Their only non-DOM effect — re-applying the onboarding gate — is done
// directly via applyOnboardingGate() at the navigation/auth sites.

function sortPlanets(planets) {
  return [...planets].sort((a, b) => (b.is_capital ? 1 : 0) - (a.is_capital ? 1 : 0) || a.name.localeCompare(b.name));
}

const TAB_ROUTES = new Set(['ship', 'planet', 'map', 'forge', 'myplanets', 'login']);

function _doNavigate(route, params) {
  // Authoritative onboarding route guard (see isOnboardingRouteBlocked): the scripted
  // tutorial gates Forge, My Planets, and the early Space Map. Hiding/disabling tabs is
  // cosmetic; this blocks every path — programmatic navigate(), async buttons, browser
  // history — from jumping ahead to a progression screen before its beat.
  if (isOnboardingRouteBlocked(route)) {
    route = onboardingSafeRoute();
    params = undefined;
  }
  if (RT.screenAbort) RT.screenAbort.abort();
  RT.screenAbort = new AbortController();
  if (RT.etaInterval) { clearInterval(RT.etaInterval); RT.etaInterval = null; }
  clearTopAlert();
  S.navParams = params || null;
  S.navSeq = (S.navSeq || 0) + 1;   // bumps every navigation so the Svelte Router remounts the screen
  S.route = route;
  closeOnboardingViewModalsOutsideRoute(route);
  // The Svelte Router (mounted into #main) renders the active screen reactively from S.route/S.navSeq;
  // _doNavigate no longer calls a registered render fn. The vanilla tab-bar chrome below stays for now.
  el('tab-bar').style.display = route === 'login' ? 'none' : 'flex';
  const topBar = el('top-bar');
  if (topBar) topBar.style.display = route === 'login' ? 'none' : 'flex';
  applyOnboardingGate();
}

// (The topbar hull/energy display is now Topbar.svelte, which reads S.ship reactively and projects
// energy itself; the old updateTopbarShipStats DOM writer was removed.)

// Live energy projection. Ship energy regenerates/drains continuously server-side. Off the ship
// screen, S.ship.energy would otherwise only update on the 30s tick SSE; we project it client-side
// from the last authoritative snapshot (re-anchored on loadShip and the SSE 'ship' event) so
// energy-gated controls (e.g. the planet biosphere/terraform buttons) stay live between ticks. The
// ship screen runs its own vitals timer that owns projection while it is open, so this global one
// steps aside there. hp does not passively regenerate, so only energy is projected.
let _energyAnchor = null;          // { shipId, base, atMs, ratePerSec, cap }
let _energyProjectionTimer = null;

function _shipEnergyRatePerSec(s) {
  const moving = shipVisuallyTraveling(s) && !s.paused_epoch_seconds;
  return shipEnergyRatePerSec(s, moving);
}

function anchorShipEnergy() {
  const s = S.ship;
  if (!s || !(s.battery_capacity > 0)) { _energyAnchor = null; return; }
  _energyAnchor = {
    shipId: s.id,
    base: Number(s.energy || 0),
    atMs: Date.now(),
    ratePerSec: _shipEnergyRatePerSec(s),
    cap: Math.max(0, s.battery_capacity ?? 0),
  };
  startEnergyProjection();
}

function _projectShipEnergy() {
  if (S.route === 'ship') return;  // the ship screen's vitals timer owns projection while open
  const s = S.ship;
  const a = _energyAnchor;
  if (!s || !a || s.id !== a.shipId || a.ratePerSec === 0) return;
  s.energy = Math.round(projectShipEnergy(a.base, a.ratePerSec, a.atMs, a.cap, Date.now()));
}

function startEnergyProjection() {
  if (_energyProjectionTimer) return;
  _energyProjectionTimer = setInterval(_projectShipEnergy, 1000);
}

function navigate(route, params) {
  if (TAB_ROUTES.has(route)) {
    S.navHistory = [];
  } else if (S.route && S.route !== route) {
    S.navHistory.push({ route: S.route, params: S.navParams });
  }
  _doNavigate(route, params);
}

function navigateBack() {
  if (!S.navHistory.length) return;
  const prev = S.navHistory.pop();
  _doNavigate(prev.route, prev.params);
}

let _backHandlerInstalled = false;
function _installBackHandler() {
  if (_backHandlerInstalled) return;
  _backHandlerInstalled = true;
  history.pushState({}, '');
  window.addEventListener('popstate', () => {
    history.pushState({}, '');
    if (S.navHistory.length) {
      const prev = S.navHistory.pop();
      _doNavigate(prev.route, prev.params);
    }
  });
}

// ── Notifications ─────────────────────────────────────────────────────────────
// updateBell removed: the bell button + unread badge are owned reactively by AppHeader.svelte (from
// $player/$route/$unreadCount). Code that changes the count just assigns S.unreadCount.

// The SSE EventSource lifecycle + onSSEEvent registry moved to sse.js (imported above); its app
// reactions are wired via setSseHooks at init.

function _loadScript(src) {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) { resolve(); return; }
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = reject;
    document.head.appendChild(s);
  });
}

async function registerPush() {
  if (!S.player) return;

  if (!('serviceWorker' in navigator) || !('Notification' in window)) return;
  if (Notification.permission === 'denied') return;
  if (!window.FIREBASE_CONFIG || !window.FIREBASE_CONFIG.projectId) return;
  try {
    if (typeof firebase === 'undefined') {
      await _loadScript('/vendor/firebase/firebase-app-compat.js');
      await _loadScript('/vendor/firebase/firebase-messaging-compat.js');
    }
    if (typeof firebase === 'undefined') return;

    const permission = await Notification.requestPermission();
    if (permission !== 'granted') return;

    if (!firebase.apps.length) {
      firebase.initializeApp(window.FIREBASE_CONFIG);
    }
    const messaging = firebase.messaging();
    const reg = await navigator.serviceWorker.ready;
    const token = await messaging.getToken({
      vapidKey: window.FIREBASE_VAPID_KEY || undefined,
      serviceWorkerRegistration: reg,
    });
    if (!token) return;
    await api('POST', `/players/${S.player.id}/fcm-token`, { token });
  } catch (err) {
    console.warn('FCM registration failed:', err);
  }
}

async function loadNotifications() {
  if (!S.player) return;
  try {
    const data = await api('GET', `/players/${S.player.id}/notifications`);
    S.notifications = data.notifications;
    S.unreadCount = data.notifications.filter(n => !n.read).length;
  } catch (e) { console.warn('loadNotifications:', e); }
}

// The notifications list is rendered reactively by NotifList.svelte (mounted into #notif-list) from
// S.notifications; the former renderNotifList() no-op and its SSE/markAllRead call sites are gone.

function openNotifDrawer() {
  // NotificationsDrawer.svelte reacts to S.notifOpen (toggles the .open class + renders the list).
  S.notifOpen = true;
}

// Re-apply onboarding gating after relevant state changes. (The old objective-bar DOM clearing it also
// did is gone — that bar is owned reactively now; see applyOnboardingGate.)
function refreshOnboardingChrome() {
  applyOnboardingGate();
}

function onboardingIsComplete() {
  return !!(S.player?.onboarding_completed_at || S.player?.onboarding_claim_complete);
}

function onboardingFlags() {
  return {
    complete: onboardingIsComplete(),
    home: !!S.player?.onboarding_home_complete,
    cargo: !!S.player?.onboarding_cargo_complete,
    voyage: !!S.player?.onboarding_voyage_complete,
    claim: !!S.player?.onboarding_claim_complete,
  };
}

// onboardingStep / isOnboardingObjective and the action->route helpers moved to onboarding-objectives.js
// (pure predicates, imported above). The hard-gate they drive (hide Forge/My Planets/early Space Map
// until the 4-beat onboarding completes) is enforced here and in TabBar.svelte.
function applyOnboardingGate() {
  // Tab visibility and the rankings button are now reactive (TabBar.svelte / AppHeader.svelte). The
  // only remaining bit is closing the leaderboard drawer (LeaderboardDrawer.svelte) during onboarding.
  if (onboardingStep()) S.leaderboardOpen = false;
}

// True when the scripted onboarding must not let the player reach `route` yet.
// Mirrors the tab-visibility rules in applyOnboardingGate, but is enforced in the
// router so programmatic navigation cannot bypass it. Profile/player-profile and
// other non-progression routes stay reachable.
function isOnboardingRouteBlocked(route) {
  const step = onboardingStep();
  if (!step || route === 'login') return false;
  if (route === 'forge' || route === 'myplanets') return true;
  if (route === 'map') {
    const actionKind = String(S.missionObjective?.action || '').split(':')[0];
    return !(step === '4/4' || actionKind === 'map');
  }
  return false;
}

// The route to fall back to when a blocked navigation is intercepted: the current
// onboarding beat's route, else the current screen, else the planet home.
function onboardingSafeRoute() {
  const actionRoute = S.missionObjective?.action
    ? onboardingRouteForAction(S.missionObjective.action)
    : null;
  if (actionRoute && !isOnboardingRouteBlocked(actionRoute)) return actionRoute;
  if (S.route && S.route !== 'login' && !isOnboardingRouteBlocked(S.route)) return S.route;
  return 'planet';
}

// maybeCelebrateOnboardingComplete moved to onboarding-flow.js (imported above). The legacy
// renderMissionObjectiveBar/clearInlineOnboardingObjective DOM clearers were removed: onboarding focus
// is reactive (the Svelte screens' `use:onbFocus` actions + Map.svelte's marker) and the
// #mission-objective-bar is left empty.

// onboardingRouteForAction, onboardingModalRouteForObjective, onboardingObjectivesMatch and
// onboardingModalCanOpen moved to onboarding-objectives.js; closeOnboardingViewModalsOutsideRoute moved
// to onboarding-flow.js (both imported above).

// ballColorName, ballQty, ballItemId moved to ball-utils.js (imported above).

function distanceBetweenNodes(a, b) {
  const dx = Number(a?.x || 0) - Number(b?.x || 0);
  const dy = Number(a?.y || 0) - Number(b?.y || 0);
  const dz = Number(a?.z || 0) - Number(b?.z || 0);
  return Math.hypot(dx, dy, dz);
}

function firstVoyageDestination(home, planets = S.planets) {
  if (!home?.node_id) return null;
  const notHome = p => p?.node_id && p.node_id !== home.node_id;
  const remembered = S.firstVoyageTargetNodeId
    ? (planets || []).find(p => notHome(p) && Number(p.node_id) === Number(S.firstVoyageTargetNodeId))
    : null;
  if (remembered) return remembered;

  const shipTargetNodeId = S.ship?.destination_node_id && Number(S.ship.destination_node_id) !== Number(home.node_id)
    ? S.ship.destination_node_id
    : ((!shipAtNode(S.ship, home.node_id) && S.ship?.current_node_id && Number(S.ship.current_node_id) !== Number(home.node_id))
      ? S.ship.current_node_id
      : null);
  const shipTarget = shipTargetNodeId
    ? (planets || []).find(p => notHome(p) && Number(p.node_id) === Number(shipTargetNodeId))
    : null;
  if (shipTarget) {
    S.firstVoyageTargetNodeId = shipTarget.node_id;
    return shipTarget;
  }

  const unclaimed = (planets || []).filter(p => notHome(p) && !p.owner_id);
  const fallback = (planets || []).filter(p => notHome(p) && p.owner_id !== S.player?.id);
  const candidates = unclaimed.length ? unclaimed : fallback;
  const target = candidates
    .slice()
    .sort((a, b) => distanceBetweenNodes(home, a) - distanceBetweenNodes(home, b))[0] || null;
  if (target?.node_id) S.firstVoyageTargetNodeId = target.node_id;
  return target;
}

// ballEtaToAfford moved to ball-utils.js (imported above).

// Scripted onboarding: one clear win across four beats — (1) make Homeworld produce
// more, (2) load balls, (3) reach the private colony target, (4) claim it.
// No forge, modules, combat, or further colonies; those come after the finale.
// climateAttributeLabel, firstObjectiveClimateAdjustment, firstObjectiveBioBody,
// firstObjectiveMissingBioStep moved to onboarding-objectives.js (imported above).

// firstObjectiveState moved to onboarding-objectives.js (imported above); its GAME / onboardingFlags /
// firstVoyageDestination couplings are injected via setObjectiveHooks at init.

async function refreshMissionObjective() {
  if (!S.player) {
    S.missionObjective = null;
    S.missionTargetPlanet = null;
    refreshOnboardingChrome();
    return null;
  }
  if (onboardingIsComplete()) {
    S.missionObjective = null;
    S.missionTargetPlanet = null;
    maybeCelebrateOnboardingComplete();
    refreshOnboardingChrome();
    return null;
  }

  const data = await api('GET', '/planets/');
  S.planets = data.planets || [];
  noteOwnerColors(S.planets);
  const owned = S.planets.filter(p => p.owner_id === S.player?.id);
  if (owned.length === 0) {
    S.missionObjective = null;
    S.missionTargetPlanet = null;
    refreshOnboardingChrome();
    return null;
  }

  const base = owned.find(p => p.is_capital) || owned[0];
  const planet = await api('GET', `/planets/${base.id}`).catch(() => base);
  const shipHere = shipAtPlanet(S.ship, planet);
  const [planetItems, shipItems] = await Promise.all([
    getPlanetInventory(planet.id),
    S.ship?.id ? getShipInventory(S.ship.id) : Promise.resolve([]),
  ]);
  S.missionTargetPlanet = planet;
  S.missionObjective = firstObjectiveState(planet, shipHere, planetItems, shipItems);

  startGameMusic();
  maybeCelebrateOnboardingComplete();
  refreshOnboardingChrome();
  queueOnboardingModalAfterGesture(S.missionObjective);
  return S.missionObjective;
}

function closeNotifDrawer() {
  S.notifOpen = false;
}

async function markAllRead() {
  if (!S.player) return;
  await api('POST', `/players/${S.player.id}/notifications/mark-read`);
  S.notifications.forEach(n => n.read = true);
  S.notifications = S.notifications;  // re-emit after the nested mutation so NotifList ($notifications) refreshes
  S.unreadCount = 0;                  // top-level assign notifies AppHeader's bell badge
}


async function afterLogin({ showCapital = false } = {}) {
  _installBackHandler();
  await refreshCurrentPlayer().catch(e => console.warn('refreshCurrentPlayer:', e));
  await loadShip();
  const capital = await getShipOrbitPlanet(S.ship);
  await loadNotifications();
  await refreshMissionObjective().catch(e => console.warn('refreshMissionObjective:', e));
  startGameMusic();
  startSSE();
  registerPush();
  // During scripted onboarding the Space Map is gated (applyOnboardingGate hides
  // it until the voyage beat), so a reload should land on the current orbit screen.
  const onboarding = !!onboardingStep();
  if ((showCapital || onboarding) && capital) {
    S.currentPlanet = capital;
    navigate('planet', { planet: capital });
  } else if (onboarding) {
    navigate('ship');
  } else {
    navigate('map');
  }
}

async function loadShip() {
  try {
    const data = await api('GET', `/ships/?owner_id=${S.player.id}`);
    const ships = data.ships || [];
    S.ship = syncShipTravelAnimation(ships.length ? ships[0] : null);
    anchorShipEnergy();
    if (S.ship?.arrival_epoch_seconds > 0 && S.ship.destination_node_id) {
      try {
        const r = await api('GET', `/ships/${S.ship.id}/path/${S.ship.destination_node_id}`);
        if (S.ship) S.ship.serverPath = r.path || null;
      } catch (_) {}
    }
  } catch (e) { console.warn('loadShip:', e); S.ship = null; }
}

async function getShipOrbitPlanet(ship) {
  if (!ship || !shipVisuallyArrived(ship)) return null;
  // Identify the orbited planet by node id, not by x/y/z: coordinates are synthetic
  // (mirrored from the client layout) and absent server-side, so position matching would
  // treat every planet as co-located and pick the first one in the list.
  const nodeId = ship.current_node_id;
  if (nodeId == null) return null;
  const atNode = p => p && p.node_id === nodeId;
  if (atNode(S.currentPlanet)) return S.currentPlanet;

  const known = S.planets.find(atNode);
  if (known) {
    try {
      const fresh = await api('GET', `/planets/${known.id}`);
      S.currentPlanet = fresh;
      return fresh;
    } catch (e) {
      console.warn('getShipOrbitPlanet refresh:', e);
      S.currentPlanet = known;
      return known;
    }
  }

  // Not in the loaded (windowed) set: ask the server for the single planet at the ship's node, instead of
  // fetching the WHOLE galaxy (`/planets/`, up to 10k full rows) — that stalled the planet screen on large
  // galaxies (stuck on LOADING). null = travelling / empty node.
  try {
    const planet = await api('GET', `/ships/${ship.id}/orbit-planet`);
    if (!planet || planet.id == null) return null;
    S.currentPlanet = planet;
    return planet;
  } catch (e) {
    console.warn('getShipOrbitPlanet:', e);
    return null;
  }
}

async function safeFetch(path, key) {
  try {
    const data = await api('GET', path);
    return data[key] || [];
  } catch (e) { console.warn(`safeFetch ${path}:`, e); return []; }
}

async function getShipInventory(shipId) {
  if (!shipId) return [];
  return safeFetch(`/ships/${shipId}/inventory`, 'items');
}

async function getPlanetInventory(planetId) {
  if (!planetId) return [];
  return safeFetch(`/planets/${planetId}/inventory`, 'items');
}

// shipCombatPreviewStats, planetGarrisonStats, attackSuccessPreview (+ the seeded Monte-Carlo PRNG,
// scaled-damage and stance/combat constants) moved to combat-preview.js (imported above).

function openCombatPreviewModal({
  title = 'ATTACK PREVIEW',
  confirmLabel = 'ATTACK',
  confirmClass = 'btn-danger',
  targetName = 'Unknown target',
  targetOwner = 'Unknown',
  targetSideTitle = 'Target',
  targetStats = null,
  targetRows = [],
  success = null,
  defenderTiesWin = false,
  warnings = [],
  errorLabel = 'Action failed',
}, onConfirm) {
  // Build the render config (the Monte-Carlo math + attacker stats stay here) and hand it to
  // CombatPreviewModal.svelte via S.combatPreview; the component renders it and runs onConfirm.
  const attacker = shipCombatPreviewStats(S.ship);
  const stance = S.ship?.stance || DEFAULT_STANCE;
  const stanceLabel = STANCE_LABELS[stance] || STANCE_LABELS[DEFAULT_STANCE];
  const attackerHp = attacker.hull > 0 ? `${fmtNumber(attacker.hp)}/${fmtNumber(attacker.hull)}` : (attacker.hp || '?');
  const targetHp = targetStats?.hull > 0 ? `${fmtNumber(targetStats.hp)}/${fmtNumber(targetStats.hull)}` : (targetStats?.hp || '?');
  const resolvedSuccess = success || attackSuccessPreview(attacker, targetStats || {}, stance, { defenderTiesWin });
  const renderedTargetRows = targetRows.length ? targetRows : [
    ['Hull', targetHp],
    ['Attack', targetStats?.attack ?? 0],
    ['Defense', targetStats?.defense ?? 0],
    ['Power', targetStats?.powered ? 'ON' : 'UNKNOWN/OFF'],
  ];
  S.combatPreview = {
    title, confirmLabel, confirmClass, targetName, targetOwner, targetSideTitle,
    attacker: { hp: attackerHp, attack: attacker.attack, defense: attacker.defense, stanceLabel },
    targetRows: renderedTargetRows, success: resolvedSuccess, warnings, errorLabel, onConfirm,
  };
}

function openAttackPreviewModal(targetShip, onConfirm) {
  const target = shipCombatPreviewStats(targetShip);
  openCombatPreviewModal({
    title: 'ATTACK PREVIEW',
    confirmLabel: 'ATTACK',
    confirmClass: 'btn-danger',
    targetName: targetShip?.name || 'Unknown target',
    targetOwner: ownerName(targetShip) || 'Unknown',
    targetSideTitle: 'Target',
    targetStats: target,
    warnings: [],
    errorLabel: 'Attack failed',
  }, onConfirm);
}

function openConquerPreviewModal(planet, onConfirm) {
  const target = planetGarrisonStats(planet);
  openCombatPreviewModal({
    title: 'CONQUER PREVIEW',
    confirmLabel: 'CONQUER',
    confirmClass: 'btn-danger',
    targetName: planet?.name || 'Unknown planet',
    targetOwner: ownerName(planet) || 'Unknown',
    targetSideTitle: 'Planet',
    targetStats: target,
    defenderTiesWin: true,
    targetRows: [
      ['Garrison HP', `${fmtNumber(target.hp)}/${fmtNumber(target.hull)}`],
      ['Attack', fmtNumber(target.attack)],
      ['Defense', fmtNumber(target.defense)],
    ],
    warnings: [],
    errorLabel: 'Conquest failed',
  }, onConfirm);
}

function openCombatResultModal({ title = 'BATTLE RESULT', tone = 'even', outcomeLabel = '', rows = [], loot = null, action = null } = {}) {
  // Rendered by CombatResultModal.svelte from S.combatResult. `action` is an optional { label, onClick }
  // call-to-action button (e.g. "go to planet" after disabling a defender on its own world).
  S.combatResult = { title, tone, outcomeLabel, rows, loot, action };
}

// The onboarding beat-modal builders (openOnboarding{Climate,Bio,Harvest,Claim,Complete}Modal), their
// maybeShow* one-time gates, showQueuedOnboardingModal and queueOnboardingModalAfterGesture moved to
// onboarding-flow.js (imported above).

function openAttackResultModal(r, targetName = 'target') {
  const won = r.attacker_wins;
  const rows = [
    ['Result', won ? 'Victory' : 'Defeat'],
    ['Rounds', fmtNumber(r.fight_rounds)],
    ['Damage dealt', fmtNumber(r.dmg_to_target)],
    ['Damage taken', fmtNumber(r.dmg_to_attacker)],
  ];
  if (S.ship?.hull > 0) rows.push(['Your ship HP', `${fmtNumber(S.ship.hp)}/${fmtNumber(S.ship.hull)}`]);
  // The defeated defender was guarding a conquerable planet at our shared orbit: offer a shortcut
  // straight to that planet (we are co-located, so its conquest panel is one tap away).
  const action = (won && r.target_planet_id) ? {
    label: `Go to ${r.target_planet_name || 'planet'}`,
    onClick: () => {
      S.combatResult = null;
      navigate('planet', { planet: { id: r.target_planet_id, node_id: r.target_planet_node_id } });
    },
  } : null;
  openCombatResultModal({
    title: 'BATTLE RESULT',
    tone: won ? 'good' : 'bad',
    outcomeLabel: `${won ? 'Victory' : 'Defeat'} vs ${targetName}`,
    rows,
    loot: r.boarded ? (r.loot || []) : null,
    action,
  });
}

function openConquerResultModal(r, planetName = 'planet') {
  const won = r.success;
  openCombatResultModal({
    title: 'CONQUEST RESULT',
    tone: won ? 'good' : 'bad',
    outcomeLabel: won ? `${planetName} conquered` : `Repelled at ${planetName}`,
    rows: [
      ['Result', won ? 'Conquered' : 'Repelled'],
      ['Rounds', fmtNumber(r.rounds)],
      ['Ship damage taken', fmtNumber(r.ship_damage_taken)],
    ],
  });
}


async function getDetectedShips(shipId) {
  if (!shipId) return [];
  return safeFetch(`/ships/${shipId}/detected-ships`, 'ships');
}

// Other players' ships visible to us anywhere on the map (sensors vs cloaking), drawn as
// markers. 'contact'-tier entries are anonymous (no owner_id/name); travelling ships carry
// hop fields so the map can interpolate their position.
async function getVisibleShips() {
  return safeFetch('/ships/visible', 'ships');
}

// Single ship-detail fetch: GET /ships/{id} serves both the player's own ship (full) and the read-only
// inspection of another player's ship. The server enforces access — a foreign ship is only returned when
// it is intel-tier visible from one of the caller's ships, as a redacted RECON view (no current energy;
// cargo contents stay behind the owner-only /inventory endpoint). Throws (403/404) otherwise.
async function getShip(shipId) {
  return api('GET', `/ships/${shipId}`);
}

// The galaxy has no coordinates: a ship's position is the layout position of its
// current node, and its destination the layout position of its destination node
// (S.nodeCoords is the map layout, keyed by node id). Distinct nodes get distinct
// float positions, so the coordinate-equality checks reduce to node identity.
function _applyNodePosition(ship) {
  const nc = S.nodeCoords;
  if (!nc) return;
  const cur = nc[ship.current_node_id];
  if (cur) { ship.x = cur.x; ship.y = cur.y; ship.z = cur.z ?? 0; }
  if (ship.destination_node_id == null) {
    ship.dest_x = ship.x; ship.dest_y = ship.y; ship.dest_z = ship.z;
  } else {
    const dst = nc[ship.destination_node_id];
    if (dst) { ship.dest_x = dst.x; ship.dest_y = dst.y; ship.dest_z = dst.z ?? 0; }
  }
}

function syncShipTravelAnimation(ship) {
  if (!ship) return null;
  _applyNodePosition(ship);
  const now = serverNowEpoch();
  if (ship.arrival_epoch_seconds === 0) {
    if (RT.travelAnim?.shipId === ship.id) RT.travelAnim = null;
  } else if (!activeTravelAnim(ship)) {
    if (RT.travelAnim?.shipId === ship.id) RT.travelAnim = null;
    if (!RT.travelAnim) RT.travelAnim = createTravelAnim(ship, Math.max(1, ship.arrival_epoch_seconds - now));
  }
  return ship;
}

// Only what the Svelte components (incl. the map's Map.svelte / map-logic) actually consume. Engine
// internals (combat math, onboarding gating, transfer endpoints, audio toggles, …) stay module-private.
export {
  S, RT, api, errorMessage, serverNowEpoch, shipEtaSecs, fmtNumber, ts, eta, clamp01,
  refreshShipHop, shipVisuallyArrived,
  shipVisuallyTraveling, shipAtNode, shipAtPlanet, createTravelAnim,
  activeTravelAnim, travelAnimComplete, startEtaTimer, shipDestName,
  ownerName, ownerLabel, row, etaRow, capitalBadge,
  withBtn, playerColor, noteOwnerColors, el, main,
  esc, alert_, showTopAlert, clearTopAlert, playUiSound, toggleSound, toggleMusic,
  saveAuth, refreshCurrentPlayer, logout,
  sortPlanets, navigate, navigateBack,
  openNotifDrawer, closeNotifDrawer, markAllRead,
  refreshMissionObjective,
  afterLogin, loadShip, getShipOrbitPlanet,
  getShipInventory, getPlanetInventory, getDetectedShips, getVisibleShips, getShip,
  openAttackPreviewModal, openConquerPreviewModal,
  openAttackResultModal, openConquerResultModal,
  syncShipTravelAnimation, onSSEEvent,
  BIO_TYPE_LABELS, SHIP_SLOT_OPTIONS,
  GAME, loadGameConfig, PLAYER_COLORS,
  rtsIcon, ballColorSwatch, ballColorEmoji, BALL_COLORS, ballQty,
  onboardingIsComplete, onboardingStep,
};
