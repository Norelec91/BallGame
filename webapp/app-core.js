/* Ball Game Mobile SPA */

// ── Config ────────────────────────────────────────────────────────────────────
const API = (() => {
  const base = window.BALL_SERVER_URL
    ? window.BALL_SERVER_URL.replace(/\/$/, '')
    : window.location.origin;
  return base + '/api';
})();

// ── State ─────────────────────────────────────────────────────────────────────
const S = {
  token: localStorage.getItem('auth_token'),
  player: JSON.parse(localStorage.getItem('player') || 'null'),
  ship: null,
  planets: [],
  currentPlanet: null,
  route: 'map',
  notifOpen: false,
  missionOpen: false,
  missionObjective: null,
  missionTargetPlanet: null,
  firstVoyageTargetNodeId: null,
  pendingMissionAction: null,
  lastOnboardingStep: null,
  notifications: [],
  unreadCount: 0,
  soundEnabled: localStorage.getItem('sound_enabled') !== '0',
  musicEnabled: localStorage.getItem('music_enabled') !== '0',
  transferCtx: null,        // {direction, itemId, itemName, max, planetId}
  onTransferComplete: null, // set by ship view for in-place update after load/unload
  sseSource: null,
  screenAbort: null,
  etaInterval: null,
  travelAnim: null,
  serverClockOffsetMs: 0,
  mapOffset: { x: 0, y: 0 },
  mapScale: 1,
  edges: [],
  navHistory: [],
  navParams: null,
};

// ── Game constants ────────────────────────────────────────────────────────────
const BIO_TYPES = ['grass', 'plant', 'tree', 'herbivore', 'carnivore'];
const BIO_TYPE_LABELS = { grass: 'Grass', plant: 'Plant', tree: 'Tree', herbivore: 'Herbivore', carnivore: 'Carnivore' };
const BIO_TYPE_OPTIONS = BIO_TYPES.map(v => ({ value: v, label: BIO_TYPE_LABELS[v] }));
const FIRST_OBJECTIVE_LOAD_TARGET = 20;  // balls to load on the scripted first voyage
const FIRST_OBJECTIVE_BIO_CHAIN = [
  { type: 'grass', attr: 'grass', label: 'Grass' },
  { type: 'plant', attr: 'plants', label: 'Plant' },
  { type: 'tree', attr: 'trees', label: 'Tree' },
  { type: 'herbivore', attr: 'herbivores', label: 'Herbivore' },
  { type: 'carnivore', attr: 'carnivores', label: 'Carnivore' },
];
const SHIP_SLOTS = ['generator', 'battery', 'engine', 'terraform', 'weapon', 'shields', 'sensors', 'cloaking'];
const SHIP_SLOT_LABELS = { generator: 'Generator', battery: 'Battery', terraform: 'Terraform', weapon: 'Weapon', shields: 'Shields', engine: 'Engine', sensors: 'Sensors', cloaking: 'Cloaking' };
const SHIP_SLOT_OPTIONS = SHIP_SLOTS.map(v => ({ value: v, label: SHIP_SLOT_LABELS[v] }));
const PLAYER_COLORS = ['#1c4fd8','#d81c1c','#1ca832','#d8b41c','#0a7a96','#8c1cd8','#808080','#d8641c'];

// Cost/balance constants. The backend (game/constants.py) is the source of truth
// and serves these via GET /config/game-constants; loadGameConfig() fetches them
// at boot. The values below are fallback defaults used before that fetch resolves
// (or offline). Keys must match the backend names — the server's startup check
// compares this object against game/constants.py and warns on any drift.
const GAME = {
  TERRAFORM_ENERGY_COST: 10,
  BIO_ENERGY_COST: 100,
  CRAFT_RED_PER_BONUS: 3_600,
  CRAFT_YELLOW_PER_BONUS: 5_000,
  CRAFT_ORANGE_PER_BONUS: 7_000,
  CRAFT_BLUE_PER_BONUS: 10_000,
  CRAFT_GREEN_PER_BONUS: 18_000,
  MAX_MODULE_BONUS: 6,
  MAX_MODULE_TOTAL_BALLS: 60_000,
  MAX_MODULE_EXCEPTIONAL_BALLS: 90_000,
  EXCEPTIONAL_CHANCE: 0.20,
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
function ballColorSwatch(color, cls = '') {
  const c = color || 'red';
  const extra = cls ? ` ${cls}` : '';
  const label = `${String(c).charAt(0).toUpperCase()}${String(c).slice(1)} ball`;
  return `<span class="ball-swatch ball-${esc(c)}${extra}" role="img" aria-label="${esc(label)}" title="${esc(label)}"></span>`;
}
function ballColorEmoji(color) {
  return ballColorSwatch(color);
}
const INVENTORY_BALL_EMOJI_COLORS = [
  ['🔴', 'red'],
  ['🟡', 'yellow'],
  ['🟠', 'orange'],
  ['🔵', 'blue'],
  ['🟢', 'green'],
  ['🟣', 'purple'],
];
const INVENTORY_BALL_LABELS = {
  red: 'Red Ball',
  yellow: 'Yellow Ball',
  orange: 'Orange Ball',
  blue: 'Blue Ball',
  green: 'Green Ball',
  purple: 'Purple Ball',
};
export const BALL_COLORS = ['red', 'yellow', 'orange', 'blue', 'green', 'purple'];
function inventoryItemBallColor(name) {
  const raw = String(name || '');
  const found = INVENTORY_BALL_EMOJI_COLORS.find(([emoji]) => raw.includes(emoji));
  if (found) return found[1];
  const normalized = raw.toLowerCase().trim();
  const direct = Object.keys(INVENTORY_BALL_LABELS).find(color => normalized === `${color} ball` || normalized === `${color}ball`);
  return direct || null;
}
function renderInventoryItemName(name) {
  const raw = String(name || '');
  const color = inventoryItemBallColor(raw);
  if (color) {
    return `<span>${esc(INVENTORY_BALL_LABELS[color])}</span>${ballColorSwatch(color, 'inventory-ball')}`;
  }
  let cleaned = raw;
  INVENTORY_BALL_EMOJI_COLORS.forEach(([emoji]) => { cleaned = cleaned.split(emoji).join(''); });
  cleaned = cleaned.replace(/\s+/g, ' ').trim();
  return `<span>${esc(cleaned || 'Item')}</span>`;
}
const SHIP_ARRIVAL_POLL_ATTEMPTS = 8;
const TOP_ALERT_DURATION_MS = 5000;


// ── Audio ─────────────────────────────────────────────────────────────────────
const UI_SOUND_FILES = {
  click: 'ui_click.wav',
  hover: 'ui_hover_tick.wav',
  confirm: 'ui_confirm.wav',
  deny: 'ui_deny.wav',
  notification: 'ui_notification_ping.wav',
  mission: 'ui_mission_complete.wav',
  conquest: 'ui_conquest_confirm.wav',
};
const _soundCache = {};
function _soundUrl(file) {
  return new URL(`./sounds/${file}`, import.meta.url).href;
}
function _audioFor(name) {
  const file = UI_SOUND_FILES[name] || UI_SOUND_FILES.click;
  if (!_soundCache[file]) {
    const a = new Audio(_soundUrl(file));
    a.preload = 'auto';
    a.volume = 0.55;
    _soundCache[file] = a;
  }
  return _soundCache[file];
}
function playUiSound(name = 'click') {
  if (!S.soundEnabled) return;
  try {
    const src = _audioFor(name);
    const a = src.cloneNode();
    a.volume = src.volume;
    a.play().catch(() => {});
  } catch (_) {}
}
function playMusic(name = 'ambient') {
  if (!S.musicEnabled) return;
  // Reserved hook for future background music.
}
function updateSoundButton() {
  const btn = el('sound-menu-btn');
  if (!btn) return;
  btn.classList.toggle('sound-off', !S.soundEnabled);
  btn.textContent = `Sound: ${S.soundEnabled ? 'On' : 'Off'}`;
  btn.title = S.soundEnabled ? 'Sound on' : 'Sound off';
  btn.setAttribute('aria-label', btn.title);
}
function updateMusicButton() {
  const btn = el('music-menu-btn');
  if (!btn) return;
  btn.classList.toggle('music-off', !S.musicEnabled);
  btn.textContent = `Music: ${S.musicEnabled ? 'On' : 'Off'}`;
  btn.title = S.musicEnabled ? 'Music on' : 'Music off';
  btn.setAttribute('aria-label', btn.title);
}
function toggleSound() {
  S.soundEnabled = !S.soundEnabled;
  localStorage.setItem('sound_enabled', S.soundEnabled ? '1' : '0');
  updateSoundButton();
  if (S.soundEnabled) playUiSound('confirm');
}
function toggleMusic() {
  S.musicEnabled = !S.musicEnabled;
  localStorage.setItem('music_enabled', S.musicEnabled ? '1' : '0');
  updateMusicButton();
  playUiSound('confirm');
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function isNetworkError(err) {
  const msg = String(err?.message || err || '').toLowerCase();
  return err instanceof TypeError ||
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('load failed') ||
    msg.includes('network request failed');
}

function errorMessage(err, fallback = 'Something went wrong.') {
  if (isNetworkError(err)) {
    return 'Connection error. Check the server or your network, then try again.';
  }
  const msg = String(err?.message || err || '').trim();
  return msg || fallback;
}

async function api(method, path, body) {
  const opts = {
    method,
    headers: { 'Content-Type': 'application/json' },
  };
  if (S.token) opts.headers['Authorization'] = `Bearer ${S.token}`;
  if (body !== undefined) opts.body = JSON.stringify(body);

  let res;
  try {
    res = await fetch(API + path, opts);
  } catch (err) {
    throw new Error(errorMessage(err));
  }

  const serverDate = res.headers.get('Date');
  const serverTime = serverDate ? Date.parse(serverDate) : NaN;
  if (!Number.isNaN(serverTime)) S.serverClockOffsetMs = serverTime - Date.now();
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: res.statusText }));
    throw new Error(err.detail || res.statusText);
  }
  return res.json();
}

function serverNowEpoch() {
  return Math.floor((Date.now() + S.serverClockOffsetMs) / 1000);
}

function shipEtaSecs(ship) {
  if (!ship) return 0;
  const final = ship.final_arrival_epoch_seconds;
  if (final && final > 0) return final - serverNowEpoch();
  return ship.arrival_epoch_seconds - serverNowEpoch();
}

function fmtNumber(value) {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n.toLocaleString() : String(value ?? '');
}

function formatLoot(loot) {
  return loot.length ? loot.map(l => `${l.item_name} ×${fmtNumber(l.quantity)}`).join(', ') : 'nothing';
}

function ts(epoch) {
  if (!epoch) return '';
  const d = new Date(epoch * 1000);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function eta(seconds) {
  if (seconds <= 0) return 'Arrived';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

function clamp01(value) {
  return Math.max(0, Math.min(1, value));
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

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

function shipAtDestination(ship) {
  return ship &&
    ship.x === ship.dest_x &&
    ship.y === ship.dest_y &&
    ship.z === ship.dest_z;
}

function shipVisuallyArrived(ship) {
  return ship &&
    (ship.arrival_epoch_seconds === 0 ||
      (shipAtDestination(ship) && serverNowEpoch() >= ship.arrival_epoch_seconds));
}

function shipVisuallyTraveling(ship) {
  return ship &&
    ship.arrival_epoch_seconds > 0 &&
    !shipVisuallyArrived(ship) &&
    ship.dest_x != null &&
    ship.dest_y != null;
}

function shipAtNode(ship, nodeId) {
  return ship && nodeId != null && ship.current_node_id === nodeId && shipVisuallyArrived(ship);
}

function shipAtPlanet(ship, planet) {
  return shipAtNode(ship, planet?.node_id);
}

function createTravelAnim(ship, etaSeconds) {
  if (!ship || etaSeconds <= 0) return null;
  const dep = ship.departure_epoch_seconds;
  const arr = ship.arrival_epoch_seconds;
  let startMs, durationMs;
  if (dep && arr && arr > dep) {
    durationMs = (arr - dep) * 1000;
    const elapsedMs = Math.max(0, serverNowEpoch() - dep) * 1000;
    startMs = Date.now() - elapsedMs;
  } else {
    durationMs = etaSeconds * 1000;
    startMs = Date.now();
  }
  return {
    shipId: ship.id,
    fromX: ship.x,
    fromY: ship.y,
    fromZ: ship.z,
    destX: ship.dest_x,
    destY: ship.dest_y,
    destZ: ship.dest_z,
    departure: ship.departure_epoch_seconds,
    startMs,
    durationMs,
  };
}

function activeTravelAnim(ship) {
  if (!ship || !S.travelAnim) return null;
  if (S.travelAnim.shipId !== ship.id) return null;
  if (S.travelAnim.fromX !== ship.x || S.travelAnim.fromY !== ship.y) return null;
  if (S.travelAnim.destX !== ship.dest_x || S.travelAnim.destY !== ship.dest_y || S.travelAnim.destZ !== ship.dest_z) return null;
  // Invalidate when the arc schedule shifted (e.g. resuming after a power outage)
  // so the animation is rebuilt from the fresh departure/arrival timestamps.
  if (S.travelAnim.departure !== ship.departure_epoch_seconds) return null;
  if (!shipVisuallyTraveling(ship)) return null;
  return S.travelAnim;
}

function travelAnimComplete(ship) {
  const anim = activeTravelAnim(ship);
  return !!anim && Date.now() - anim.startMs >= anim.durationMs;
}

function startEtaTimer(arrivalEpoch) {
  if (S.etaInterval) clearInterval(S.etaInterval);
  S.etaInterval = setInterval(async () => {
    const etaEl = document.getElementById('eta-value');
    if (!etaEl) { clearInterval(S.etaInterval); S.etaInterval = null; return; }
    if (S.ship && S.ship.paused_epoch_seconds) { etaEl.textContent = 'Stranded'; return; }
    const secs = arrivalEpoch - serverNowEpoch();
    etaEl.textContent = secs > 0 ? eta(secs) : 'Arrived';
    if (secs <= 0) {
      clearInterval(S.etaInterval);
      S.etaInterval = null;
      const orbitPlanet = await refreshShipArrival();
      if (S.route === 'planet') navigate('planet', { planet: orbitPlanet || S.currentPlanet });
      else if (S.route === 'ship') navigate('ship');
    }
  }, 1000);
}

function coords(x, y, z) { return `(${x}, ${y}, ${z})`; }
function shipDestName(ship) {
  if (!ship) return '';
  return ship.destination_node?.name || ship.dest_node?.name || ship.destination?.name || ship.dest_name || '';
}

function shipDestLabel(ship) {
  const name = shipDestName(ship);
  return name ? esc(name) : 'Selected destination';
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
async function withScreen(fn) {
  // Park the planet canvas back to its permanent holder before the DOM is replaced,
  // so the WebGL context is never lost during navigation.
  const _holder = document.getElementById('planet-canvas-holder');
  const _canvas = document.getElementById('planet-canvas');
  if (_holder && _canvas && _canvas.parentElement !== _holder) {
    window.pausePlanetViewer?.();
    _holder.appendChild(_canvas);
  }
  try {
    await fn();
  } catch (e) {
    main().innerHTML = alert_('err', errorMessage(e));
  }
}
function playerColor(ownerId) { return PLAYER_COLORS[ownerId % PLAYER_COLORS.length]; }
function el(id) { return document.getElementById(id); }
function main() { return el('main'); }


const STANCE_LABELS = {
  neutral:    'Neutral',
  aggressive: 'Aggressive',
  defensive:  'Defensive',
  evasive:    'Evasive',
};
const GARRISON_BASE_HP          = 100;
const GARRISON_HP_PER_LEVEL     = 150;
const GARRISON_HP_PER_STABILITY = 3;

function esc(str) {
  if (str == null) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function spinner() {
  return '<div class="spinner"></div>';
}

function alert_(type, msg) {
  const icons = { err: 'warn', ok: 'ok', info: 'info' };
  return `<div class="alert alert-${type}">${rtsIcon(icons[type] || 'info')} <span>${esc(msg)}</span></div>`;
}

let _alertTimer = null;

function clearTopAlert() {
  const box = el('top-alert');
  if (!box) return;
  if (_alertTimer) { clearTimeout(_alertTimer); _alertTimer = null; }
  box.innerHTML = '';
  box.classList.remove('active', 'fading');
}

function _fadeOutAlert() {
  const box = el('top-alert');
  if (!box || !box.classList.contains('active')) return;
  if (_alertTimer) { clearTimeout(_alertTimer); _alertTimer = null; }
  box.classList.add('fading');
  setTimeout(() => { if (box.classList.contains('fading')) clearTopAlert(); }, 360);
}

function showTopAlert(type, msg, opts = {}) {
  const box = el('top-alert');
  if (!box) return;
  if (_alertTimer) { clearTimeout(_alertTimer); _alertTimer = null; }
  box.classList.remove('fading');
  box.innerHTML = alert_(type, msg);
  box.classList.add('active');
  if (!opts.silent) playUiSound(type === 'err' ? 'deny' : type === 'ok' ? 'confirm' : 'notification');

  _alertTimer = setTimeout(_fadeOutAlert, TOP_ALERT_DURATION_MS);

  const alertEl = box.querySelector('.alert');
  if (!alertEl) return;
  let startX = null, startY = null;
  alertEl.addEventListener('touchstart', e => {
    startX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
    alertEl.style.transition = 'none';
  }, { passive: true });
  alertEl.addEventListener('touchmove', e => {
    if (startX === null) return;
    const dx = e.touches[0].clientX - startX;
    const dy = e.touches[0].clientY - startY;
    if (Math.abs(dy) > Math.abs(dx)) return;
    alertEl.style.transform = `translateX(${dx}px)`;
    alertEl.style.opacity = String(Math.max(0, 1 - Math.abs(dx) / 160));
  }, { passive: true });
  alertEl.addEventListener('touchend', e => {
    if (startX === null) return;
    const dx = e.changedTouches[0].clientX - startX;
    alertEl.style.transition = 'transform 0.2s, opacity 0.2s';
    if (Math.abs(dx) > 72) {
      alertEl.style.transform = `translateX(${dx > 0 ? 300 : -300}px)`;
      alertEl.style.opacity = '0';
      setTimeout(clearTopAlert, 210);
    } else {
      alertEl.style.transform = '';
      alertEl.style.opacity = '';
    }
    startX = null;
  }, { passive: true });
}

function saveAuth(player, token) {
  S.token = token;
  S.player = player;
  localStorage.setItem('auth_token', token);
  localStorage.setItem('player', JSON.stringify(player));
  updateAccountMenu();
}

function logout() {
  S.token = null;
  S.player = null;
  S.ship = null;
  S.missionObjective = null;
  S.missionTargetPlanet = null;
  S.pendingMissionAction = null;
  localStorage.removeItem('auth_token');
  localStorage.removeItem('player');
  if (S.sseSource) { S.sseSource.close(); S.sseSource = null; }
  el('tab-bar').style.display = 'none';
  closeMissionDrawer();
  closeAccountMenu();
  updateAccountMenu();
  updateMissionButton();
  updateHeaderControls();
  navigate('login');
}

function updateAccountMenu() {
  const btn = el('account-btn');
  const menu = el('account-menu');
  if (!btn || !menu) return;
  btn.textContent = S.player?.username || '';
  btn.disabled = !S.player;
  menu.classList.remove('open');
  btn.setAttribute('aria-expanded', 'false');
}

function updateHeaderControls() {
  const loggedIn = !!S.player && S.route !== 'login';
  const account = el('account-menu');
  const bell = el('bell-btn');
  const mission = el('mission-btn');
  if (account) account.style.display = loggedIn ? 'block' : 'none';
  if (bell) bell.style.display = loggedIn ? 'inline-flex' : 'none';
  if (mission) {
    mission.hidden = true;
    mission.style.display = 'none';
  }
  if (!loggedIn) closeAccountMenu();
  updateMissionButton();
  updateSoundButton();
  updateMusicButton();
}

function toggleAccountMenu() {
  if (!S.player) return;
  const menu = el('account-menu');
  const btn = el('account-btn');
  if (!menu || !btn) return;
  const open = !menu.classList.contains('open');
  menu.classList.toggle('open', open);
  btn.setAttribute('aria-expanded', String(open));
}

function closeAccountMenu() {
  const menu = el('account-menu');
  const btn = el('account-btn');
  menu?.classList.remove('open');
  btn?.setAttribute('aria-expanded', 'false');
}

function sortPlanets(planets) {
  return [...planets].sort((a, b) => (b.is_capital ? 1 : 0) - (a.is_capital ? 1 : 0) || a.name.localeCompare(b.name));
}

// ── Router ────────────────────────────────────────────────────────────────────
const routes = {};
function register(name, fn) { routes[name] = fn; }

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
  if (S.screenAbort) S.screenAbort.abort();
  S.screenAbort = new AbortController();
  if (S.etaInterval) { clearInterval(S.etaInterval); S.etaInterval = null; }
  clearTopAlert();
  S.navParams = params || null;
  S.route = route;
  const fn = routes[route];
  if (!fn) { main().innerHTML = `<div class="section">Screen not found: ${route}</div>`; return; }
  el('tab-bar').style.display = route === 'login' ? 'none' : 'flex';
  const topBar = el('top-bar');
  if (topBar) topBar.style.display = route === 'login' ? 'none' : 'flex';
  updateHeaderControls();
  fn(params ?? undefined);
  el('tab-bar').querySelectorAll('button').forEach(b => {
    b.classList.toggle('active', b.dataset.route === route);
  });
  applyOnboardingGate();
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
function updateBell() {
  const btn = el('bell-btn');
  const cnt = el('bell-count');
  if (!btn || !cnt) return;
  btn.style.display = S.player && S.route !== 'login' ? 'inline-flex' : 'none';
  btn.classList.toggle('has-unread', S.unreadCount > 0);
  if (S.unreadCount > 0) {
    cnt.textContent = S.unreadCount > 99 ? '99+' : fmtNumber(S.unreadCount);
    cnt.style.display = 'block';
  } else {
    cnt.style.display = 'none';
  }
}

let _sseRetryMs = 2000;

const _sseHandlers = {};
function onSSEEvent(event, fn) {
  if (!_sseHandlers[event]) _sseHandlers[event] = [];
  _sseHandlers[event].push(fn);
}

function startSSE() {
  if (!S.player || S.sseSource) return;
  const src = new EventSource(`${API}/players/${S.player.id}/notifications/stream?token=${encodeURIComponent(S.token)}`);
  S.sseSource = src;
  src.onopen = () => { _sseRetryMs = 2000; };
  // Unnamed events: initial unread_count on connect
  src.onmessage = (e) => {
    const data = JSON.parse(e.data);
    if (data.unread_count !== undefined) { S.unreadCount = data.unread_count; updateBell(); }
  };
  // Named event: notification
  src.addEventListener('notification', (e) => {
    const data = JSON.parse(e.data);
    if (Array.isArray(data)) {
      S.notifications.unshift(...data);
      S.unreadCount += data.filter(n => !n.read).length;
      updateBell();
      if (S.notifOpen) renderNotifList();
      if (data.some(n => !n.silent)) playUiSound('notification');
      data.filter(n => !n.silent).forEach(n => showTopAlert('info', n.text, { silent: true }));
    }
  });
  // Named event: planet state change from tick / colonize
  src.addEventListener('planet', (e) => {
    const data = JSON.parse(e.data);
    const idx = S.planets.findIndex(p => p.id === data.id);
    if (idx !== -1) Object.assign(S.planets[idx], data);
    if (S.currentPlanet?.id === data.id) Object.assign(S.currentPlanet, data);
    (_sseHandlers['planet'] || []).forEach(fn => fn(data));
    if (S.missionOpen || S.missionObjective) refreshMissionObjective().catch(() => {});
  });
  // Named event: ship state change from tick
  src.addEventListener('ship', (e) => {
    const data = JSON.parse(e.data);
    if (S.ship?.id === data.id) {
      S.ship = syncShipTravelAnimation({ ...S.ship, ...data });
      (_sseHandlers['ship'] || []).forEach(fn => fn(data));
      if (S.missionOpen || S.missionObjective) refreshMissionObjective().catch(() => {});
    } else {
      (_sseHandlers['foreign_ship'] || []).forEach(fn => fn(data));
    }
  });
  // Named event: player profile updated (debug_mode etc.)
  src.addEventListener('player', (e) => {
    const data = JSON.parse(e.data);
    if (S.player?.id === data.id) Object.assign(S.player, data);
    (_sseHandlers['player'] || []).forEach(fn => fn(data));
  });
  // Named event: new planets added to galaxy
  src.addEventListener('galaxy_updated', () => {
    (_sseHandlers['galaxy_updated'] || []).forEach(fn => fn());
  });
  src.onerror = () => {
    src.close();
    S.sseSource = null;
    setTimeout(() => { _sseRetryMs = Math.min(_sseRetryMs * 2, 60000); startSSE(); }, _sseRetryMs);
  };
}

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
    updateBell();
  } catch (e) { console.warn('loadNotifications:', e); }
}

function renderNotifList() {
  const list = el('notif-list');
  if (!S.notifications.length) {
    list.innerHTML = '<div class="notif-empty">NO NOTIFICATIONS</div>';
    return;
  }
  list.innerHTML = S.notifications.map(n => `
    <div class="notif-item ${n.read ? '' : 'unread'}">
      <div>${esc(n.text)}</div>
      <div class="notif-time">${ts(n.created_at)}</div>
    </div>
  `).join('');
}

function openNotifDrawer() {
  S.notifOpen = true;
  el('notif-drawer').classList.add('open');
  renderNotifList();
}

// Active objective
function updateMissionButton() {
  const btn = el('mission-btn');
  const dot = el('mission-dot');
  if (btn) {
    btn.hidden = true;
    btn.style.display = 'none';
    btn.classList.toggle('has-objective', false);
    btn.title = 'Mission log';
  }
  if (dot) dot.style.display = S.missionObjective ? 'block' : 'none';
  applyOnboardingGate();
  renderMissionObjectiveBar();
}

// Hard-gate during the scripted first 10 minutes: hide Forge and My Planets until
// the 3-beat onboarding completes. Space Map stays hidden until the active step
// needs it, because onboarding now guides the player by highlighting real controls.
function onboardingStep() {
  const o = S.missionObjective;
  return (o && typeof o.step === 'string' && o.step.endsWith('/3')) ? o.step : null;
}

function isOnboardingObjective(objective = S.missionObjective) {
  return !!(objective && typeof objective.step === 'string' && objective.step.endsWith('/3'));
}

function applyOnboardingGate() {
  const step = onboardingStep();
  const active = !!step;

  // Rankings is hidden and disabled during scripted onboarding; close it if open.
  const rankingsBtn = el('rankings-btn');
  if (rankingsBtn) {
    rankingsBtn.style.display = active ? 'none' : '';
    rankingsBtn.disabled = active;
  }
  if (active) el('leaderboard-drawer')?.classList.remove('open');

  const bar = el('tab-bar');
  if (!bar) return;
  const actionKind = String(S.missionObjective?.action || '').split(':')[0];
  const allowMap = step === '3/3' || actionKind === 'map';
  bar.querySelectorAll('button[data-route]').forEach(btn => {
    const route = btn.dataset.route;
    let hide = false;
    if (active) {
      if (route === 'forge' || route === 'myplanets') hide = true;
      else if (route === 'map') hide = !allowMap;
    }
    btn.style.display = hide ? 'none' : '';
    // Hidden tabs (Forge / My Planets, and Map until allowed) are also disabled so
    // they stay inert regardless of onboarding focus state.
    btn.disabled = hide;
  });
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
    return !(step === '3/3' || actionKind === 'map');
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

// Fire the first-voyage celebration exactly once, on the 3/3 -> done transition.
// firstObjectiveState only returns null after the ship arrives at the scripted
// destination, so a cleared objective that was just at '3/3' is an unambiguous win.
function maybeCelebrateOnboardingComplete() {
  const step = onboardingStep();
  if (step) { S.lastOnboardingStep = step; return; }
  if (S.lastOnboardingStep === '3/3' && S.player) {
    const key = `onboardingComplete:${S.player.id}`;
    if (!localStorage.getItem(key)) {
      localStorage.setItem(key, '1');
      openOnboardingCompleteModal();
    }
  }
  S.lastOnboardingStep = null;
}

function renderMissionObjectiveBar() {
  const bar = el('mission-objective-bar');
  if (!bar) return;
  const objective = S.player && S.route !== 'login' ? S.missionObjective : null;
  const showTopObjective = objective && !isOnboardingObjective(objective);
  if (!showTopObjective) {
    bar.classList.remove('active');
    bar.innerHTML = '';
    clearInlineOnboardingObjective();
    applyOnboardingFocus(objective && isOnboardingObjective(objective) ? objective : null);
    return;
  }

  bar.classList.add('active');
  bar.innerHTML = `
    <button type="button" class="mission-objective-pill" id="mission-objective-btn"
      data-mission-action="${esc(showTopObjective.action)}"
      title="${esc(showTopObjective.body)}"
      aria-label="${esc(`${showTopObjective.title}. ${showTopObjective.cta}`)}">
      <span class="mission-objective-icon">${rtsIcon('flag')}</span>
      <span class="mission-objective-copy">
        <span class="mission-objective-kicker">Objective ${esc(showTopObjective.step)}</span>
        <strong>${esc(showTopObjective.title)}</strong>
      </span>
      <span class="mission-objective-cta">${esc(showTopObjective.cta)}</span>
    </button>`;
  clearInlineOnboardingObjective();
  applyOnboardingFocus(null);
}

function clearInlineOnboardingObjective() {
  const existing = el('mission-objective-inline');
  existing?.remove();
}

function clearOnboardingFocus() {
  restoreOnboardingControlLocks();
  document.body.classList.remove('onboarding-focus-active');
  document.body.removeAttribute('data-onboarding-focus');
  document.querySelectorAll('.onboarding-focus-target,.onboarding-focus-context').forEach(node => {
    node.classList.remove('onboarding-focus-target', 'onboarding-focus-context');
    node.removeAttribute('data-onboarding-focus');
  });
}

function onboardingRouteForAction(action) {
  const kind = String(action || '').split(':')[0];
  if (kind === 'map') return 'map';
  if (kind === 'ship') return 'ship';
  return 'planet';
}

function onboardingTabTarget(route) {
  return route ? document.querySelector(`#tab-bar button[data-route="${route}"]`) : null;
}

function restoreOnboardingControlLocks() {
  document.querySelectorAll('[data-onboarding-disabled]').forEach(control => {
    if (control.dataset.onboardingDisabled === 'button') control.disabled = false;
    if (control.dataset.onboardingPrevTabindex !== undefined) {
      control.setAttribute('tabindex', control.dataset.onboardingPrevTabindex);
    } else if (control.dataset.onboardingNoTabindex === '1') {
      control.removeAttribute('tabindex');
    }
    if (control.dataset.onboardingPrevAriaDisabled !== undefined) {
      control.setAttribute('aria-disabled', control.dataset.onboardingPrevAriaDisabled);
    } else if (control.dataset.onboardingNoAriaDisabled === '1') {
      control.removeAttribute('aria-disabled');
    }
    delete control.dataset.onboardingDisabled;
    delete control.dataset.onboardingPrevTabindex;
    delete control.dataset.onboardingNoTabindex;
    delete control.dataset.onboardingPrevAriaDisabled;
    delete control.dataset.onboardingNoAriaDisabled;
  });
}

function lockOnboardingControl(control) {
  if (!control || control.dataset.onboardingDisabled) return;
  if (control.tagName === 'BUTTON') {
    if (!control.disabled) {
      control.disabled = true;
      control.dataset.onboardingDisabled = 'button';
    }
    return;
  }

  control.dataset.onboardingDisabled = 'control';
  if (control.hasAttribute('tabindex')) {
    control.dataset.onboardingPrevTabindex = control.getAttribute('tabindex');
  } else {
    control.dataset.onboardingNoTabindex = '1';
  }
  if (control.hasAttribute('aria-disabled')) {
    control.dataset.onboardingPrevAriaDisabled = control.getAttribute('aria-disabled');
  } else {
    control.dataset.onboardingNoAriaDisabled = '1';
  }
  control.setAttribute('tabindex', '-1');
  control.setAttribute('aria-disabled', 'true');
}

function isOnboardingControlLocked(control) {
  return !!control?.dataset.onboardingDisabled;
}

function isOnboardingControlAllowed(control) {
  return !!(
    control?.closest('#top-bar')
    // Surfaces opened from the top bar stay fully interactive during onboarding.
    // Rankings is gated separately (hidden/disabled) in applyOnboardingGate.
    || control?.closest('#notif-drawer')
    || control?.closest('.profile-screen')
    || control?.classList.contains('onboarding-focus-target')
    || control?.closest('.onboarding-focus-target')
  );
}

function applyOnboardingControlLocks() {
  document.querySelectorAll('button,.inventory-item-row.item-row-actionable').forEach(control => {
    if (!isOnboardingControlAllowed(control)) lockOnboardingControl(control);
  });
}

function onboardingOpenModalCloseTarget() {
  return document.querySelector(
    '#planet-hold-modal.open #planet-hold-close, #ship-hold-modal.open #ship-hold-close, #transfer-modal.open #transfer-cancel'
  );
}

function onboardingMapNodeId(objective = S.missionObjective) {
  if (!objective || !isOnboardingObjective(objective)) return null;
  const [kind, nodeId] = String(objective.action || '').split(':');
  return kind === 'map' && nodeId ? nodeId : null;
}

function onboardingLoadObjectiveParts(objective = S.missionObjective) {
  if (!objective || !isOnboardingObjective(objective)) return null;
  const [kind, itemId, color] = String(objective.action || '').split(':');
  if (kind !== 'load-balls') return null;
  return { itemId, color };
}

function isOnboardingLoadBallsRow(row, objective = S.missionObjective) {
  const load = onboardingLoadObjectiveParts(objective);
  if (!row || !load || row.dataset.transferDirection !== 'load') return false;
  return (!!load.itemId && row.dataset.itemId === load.itemId)
    || (!!load.color && row.dataset.ballColor === load.color)
    || (!load.itemId && !load.color);
}

function onboardingLoadRowTargetQty(row) {
  if (!isOnboardingLoadBallsRow(row)) return 0;
  const maxQty = parseInt(row?.dataset.max || '0', 10) || 0;
  return Math.max(1, Math.min(FIRST_OBJECTIVE_LOAD_TARGET, maxQty || FIRST_OBJECTIVE_LOAD_TARGET));
}

function onboardingLoadItemTargetQty(item, source, maxQty) {
  const load = onboardingLoadObjectiveParts();
  if (!load || source !== 'planet') return 0;
  const color = inventoryItemBallColor(item?.name);
  const matches = (!!load.itemId && String(item?.item_id) === load.itemId)
    || (!!load.color && color === load.color)
    || (!load.itemId && !load.color);
  if (!matches) return 0;
  return Math.max(1, Math.min(FIRST_OBJECTIVE_LOAD_TARGET, Number(maxQty || FIRST_OBJECTIVE_LOAD_TARGET)));
}

function markOnboardingFocusTarget(target, context = null) {
  if (!target) return false;
  target.classList.add('onboarding-focus-target');
  target.setAttribute('data-onboarding-focus', '1');
  const shell = context || target.closest(
    '.terraform-preview-row,.bio-health-step,.inventory-item-row,.vitals-hold-card,.vitals-step,.map-target-card,.map-target-row,.section,.tab-bar'
  );
  if (shell && shell !== target) shell.classList.add('onboarding-focus-context');
  return true;
}

function onboardingPlanetTarget(kind, arg1, arg2) {
  if (kind === 'terraform') {
    const value = arg2 === 'increase' ? '1' : '0';
    return document.querySelector(`[data-terraform="${arg1}:${value}"]`);
  }

  if (kind === 'bio') {
    const panel = el('biosphere-panel');
    return arg1
      ? panel?.querySelector(`[data-bio-add="${arg1}"]`)
      : panel?.querySelector('[data-bio-add]');
  }

  if (kind === 'load-balls') {
    const modalOpen = el('planet-hold-modal')?.classList.contains('open');
    if (!modalOpen) return el('planet-hold-card');

    const inventory = el('planet-hold-items');
    const row = (arg1
      ? inventory?.querySelector(`[data-item-menu][data-transfer-direction="load"][data-item-id="${arg1}"]`)
      : null)
      || (arg2 ? inventory?.querySelector(`[data-item-menu][data-transfer-direction="load"][data-ball-color="${arg2}"]`) : null)
      || inventory?.querySelector('[data-item-menu][data-transfer-direction="load"]');
    if (!row) return el('planet-hold-close') || el('planet-hold-items');
    if (row.classList.contains('is-transfer-open')) {
      const targetQty = onboardingLoadRowTargetQty(row);
      const currentQty = getInventoryInlineTransferQty(row);
      if (targetQty && currentQty < targetQty) return row.querySelector('[data-transfer-qty-step="1"]') || row.querySelector('.inventory-inline-transfer-row') || row;
      if (targetQty && currentQty > targetQty) return row.querySelector('[data-transfer-qty-step="-1"]') || row.querySelector('.inventory-inline-transfer-row') || row;
      return row.querySelector('[data-transfer-confirm]') || row;
    }
    if (row.classList.contains('is-expanded')) return row;
    return row;
  }

  return null;
}

function onboardingMapTarget() {
  const nodeId = onboardingMapNodeId();
  const selectedNodeId = el('map-panel')?.dataset.selectedNodeId || '';
  const moveBtn = el('map-actions')?.querySelector('[data-map-action="move"]');
  if (moveBtn && (!nodeId || selectedNodeId === String(nodeId))) return moveBtn;
  const planetTarget = el('map-onboarding-target');
  if (planetTarget && !planetTarget.hidden) return planetTarget;
  return moveBtn
    || el('map-panel')?.querySelector('.map-context-btn')
    || el('map-canvas');
}

function applyOnboardingFocus(objective = S.missionObjective) {
  clearOnboardingFocus();
  if (!objective || !isOnboardingObjective(objective) || S.route === 'login') return;

  const [kind, arg1, arg2] = String(objective.action || '').split(':');
  const route = onboardingRouteForAction(objective.action);
  let target = null;

  if (S.route !== route) {
    target = onboardingOpenModalCloseTarget() || onboardingTabTarget(route);
  } else if (kind === 'map') {
    target = onboardingMapTarget();
  } else if (kind === 'ship') {
    target = el('ship-energy-card') || el('ship-command');
  } else {
    target = onboardingPlanetTarget(kind, arg1, arg2);
  }

  if (!target) target = onboardingTabTarget(route);
  if (!target) return;

  document.body.classList.add('onboarding-focus-active');
  document.body.dataset.onboardingFocus = kind || 'action';
  markOnboardingFocusTarget(target);
  applyOnboardingControlLocks();
}

let _missionObjectiveRenderScheduled = false;
function scheduleMissionObjectiveRender() {
  if (_missionObjectiveRenderScheduled) return;
  _missionObjectiveRenderScheduled = true;
  requestAnimationFrame(() => {
    _missionObjectiveRenderScheduled = false;
    renderMissionObjectiveBar();
  });
}

function installMissionObjectiveObserver() {
  const root = main();
  if (!root || root.dataset.missionObjectiveObserver === '1') return;
  const observer = new MutationObserver(() => scheduleMissionObjectiveRender());
  observer.observe(root, { childList: true, subtree: true });
  root.dataset.missionObjectiveObserver = '1';
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', installMissionObjectiveObserver, { once: true });
} else {
  installMissionObjectiveObserver();
}
document.addEventListener('map:rendered', scheduleMissionObjectiveRender);

function ballColorName(color) {
  const c = color || 'red';
  return `${c.charAt(0).toUpperCase()}${c.slice(1)}`;
}

function ballQty(items, color = 'red') {
  const type = `balls_${color}`;
  const label = `${color} ball`;
  return (items || [])
    .filter(item => item.type === type || String(item.name || '').toLowerCase().includes(label))
    .reduce((sum, item) => sum + (item.quantity || 0), 0);
}

function ballItemId(items, color = 'red') {
  const type = `balls_${color}`;
  const label = `${color} ball`;
  const item = (items || []).find(row =>
    row.type === type || String(row.name || '').toLowerCase().includes(label)
  );
  return item?.item_id ?? null;
}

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

function ballEtaToAfford(cost, have, ratePerSec) {
  if (have >= cost || ratePerSec <= 0) return null;
  const secs = Math.ceil((cost - have) / ratePerSec);
  if (secs < 60) return '<1m';
  if (secs < 3600) return `~${Math.ceil(secs / 60)}m`;
  if (secs < 86400) return `~${Math.ceil(secs / 3600)}h`;
  return `~${Math.ceil(secs / 86400)}d`;
}

// Scripted first 10 minutes: one clear win across three beats —
// (1) make Homeworld produce more, (2) load balls, (3) reach the private colony target.
// No forge, modules, combat, or second colony; those come after the finale.
function firstObjectiveState(p, ownedPlanetCount, shipHere, planetItems = [], shipItems = []) {
  if (!p?.is_capital || ownedPlanetCount !== 1) return null;

  const color = p.ball_color || 'red';
  const colorLabel = ballColorName(color);
  const planetBalls = ballQty(planetItems, color);
  const shipBalls = ballQty(shipItems, color);
  const shipEnergy = S.ship?.energy || 0;
  const voyageDestination = firstVoyageDestination(p);
  const voyageNodeId = voyageDestination?.node_id ?? null;
  const arrivedAtVoyageDestination = voyageNodeId
    ? shipAtNode(S.ship, voyageNodeId)
    : (!shipHere && shipVisuallyArrived(S.ship));

  const checks = [
    { label: 'Homeworld production raised', done: (p.stability || 0) >= 1 },
    { label: `${FIRST_OBJECTIVE_LOAD_TARGET} balls loaded aboard`, done: shipBalls >= FIRST_OBJECTIVE_LOAD_TARGET },
    { label: `Reached ${voyageDestination?.name || 'a nearby world'}`, done: arrivedAtVoyageDestination },
  ];

  // Beat 1 — Make Homeworld produce more (reach Stability 1, which doubles output).
  if ((p.stability || 0) < 1) {
    if ((p.level || 0) < 1) {
      const attr = (p.atmosphere < 9 || p.atmosphere > 89) ? 'atmosphere' : 'temperature';
      const value = p[attr];
      const direction = value < 9 ? 'increase' : 'decrease';
      return {
        step: '1/3',
        title: `Warm up ${attr}`,
        body: `Nudge ${attr} into the ${fmtNumber(9)}-${fmtNumber(89)} band so Homeworld reaches Level ${fmtNumber(1)} and can support life. Current ${attr}: ${fmtNumber(value)}/${fmtNumber(100)}.`,
        action: `terraform:${attr}:${direction}`,
        cta: `Adjust ${attr}`,
        checks,
      };
    }
    if (!shipHere) {
      return {
        step: '1/3',
        title: 'Bring the ship home',
        body: 'Adding life draws on your ship’s energy, so the ship must be in orbit of Homeworld.',
        action: 'map',
        cta: 'Open map',
        checks,
      };
    }
    if (shipEnergy < 100) {
      return {
        step: '1/3',
        title: 'Charge ship energy',
        body: `Adding life uses ${fmtNumber(100)} ship energy. Current energy: ${fmtNumber(shipEnergy)}. Keep the ship in orbit while the generator charges.`,
        action: 'ship',
        cta: 'Open ship',
        checks,
      };
    }
    const missingBio = FIRST_OBJECTIVE_BIO_CHAIN.find(step => (p[step.attr] || 0) < 1);
    return {
      step: '1/3',
      title: `Add ${missingBio?.label || 'the last species'}`,
      body: 'Complete Homeworld’s biosphere. The final species lifts stability and doubles how fast Homeworld produces balls.',
      action: `bio:${missingBio?.type || 'carnivore'}`,
      cta: `Add ${missingBio?.label || 'life'}`,
      checks,
    };
  }

  // Beat 2 — Load the harvest into the ship.
  if (shipBalls < FIRST_OBJECTIVE_LOAD_TARGET) {
    if (!shipHere) {
      return {
        step: '2/3',
        title: 'Bring the ship home',
        body: `${colorLabel} balls are produced on Homeworld. Your ship must be in orbit before it can load cargo.`,
        action: 'map',
        cta: 'Open map',
        checks,
      };
    }
    return {
      step: '2/3',
      title: `Load ${FIRST_OBJECTIVE_LOAD_TARGET} ${colorLabel} Balls`,
      body: planetBalls > 0
        ? `Move ${colorLabel.toLowerCase()} balls from Homeworld into the ship hold — the harvest to carry on your first voyage.`
        : `Homeworld is producing now. Wait for the next tick, then load ${colorLabel.toLowerCase()} balls from Planet Inventory.`,
      action: `load-balls:${ballItemId(planetItems, color) || ''}:${color}`,
      cta: planetBalls > 0 ? 'Load balls' : 'Check inventory',
      checks,
    };
  }

  // Beat 3 — Set course for the server-created colony target; completes only on arrival.
  if (arrivedAtVoyageDestination) return null;
  return {
    step: '3/3',
    title: `Reach ${voyageDestination?.name || 'a nearby world'}`,
    body: voyageDestination
      ? `Open the Space Map, select ${voyageDestination.name}, tap Move Here, then wait for arrival.`
      : 'Open the Space Map, select the colony target, tap Move Here, then wait for arrival.',
    action: voyageNodeId ? `map:${voyageNodeId}` : 'map',
    cta: 'Open map',
    checks,
  };
}

// Post-tutorial defensive goals for players still in the protected early game.
// Returns null once defenses are in good shape.
function defenderObjectiveState(owned, ship) {
  const colonies = owned.filter(p => !p.is_capital);
  const shipDefending = !!(ship && ship.arrival_epoch_seconds === 0 && ship.current_node_id &&
    colonies.some(p => p.node_id === ship.current_node_id));
  const checks = [
    { label: 'Capital is conquest-proof', done: true },
    { label: 'Ship stationed at a colony', done: shipDefending },
    { label: 'A colony has stability', done: colonies.some(p => (p.stability || 0) >= 1) },
  ];

  if (!shipDefending) {
    return {
      step: 'Defense',
      title: 'Post a defender',
      body: 'Your capital is always safe, but other colonies are not. A ship parked in a colony’s orbit blocks enemy conquest and terraforming — move your ship to a colony to guard it.',
      action: 'map',
      cta: 'Open map',
      checks,
    };
  }

  const weak = colonies.find(p => (p.stability || 0) < 1);
  if (weak) {
    return {
      step: 'Defense',
      title: 'Strengthen a colony',
      body: `Higher level and stability make "${weak.name}" harder to conquer. Build its biosphere to raise stability before your novice protection ends.`,
      action: 'map',
      cta: 'Open map',
      checks,
    };
  }

  return null;
}

function renderMissionLoading(text = 'LOADING MISSION') {
  const body = el('mission-body');
  if (body) body.innerHTML = `<div class="mission-empty">${esc(text)}</div>`;
}

function renderMissionDrawer() {
  const body = el('mission-body');
  if (!body) return;

  const objective = S.missionObjective;
  if (!objective) {
    body.innerHTML = `
      <div class="mission-empty">
        <div class="mission-empty-title">NO ACTIVE MISSION</div>
      </div>`;
    return;
  }

  body.innerHTML = `
    <div class="mission-briefing" data-mission-action="${esc(objective.action)}">
      <div class="mission-kicker">
        <span class="chip chip-accent">Step ${esc(objective.step)}</span>
      </div>
      <div class="mission-title">${esc(objective.title)}</div>
      <div class="mission-copy">${esc(objective.body)}</div>
      <div class="mission-checklist">
        ${objective.checks.map(check => `
          <div class="mission-check ${check.done ? 'done' : ''}">
            ${check.done ? rtsIcon('ok') : '<span class="mission-dot"></span>'}
            <span>${esc(check.label)}</span>
          </div>`).join('')}
      </div>
      <button class="btn btn-primary btn-full mission-cta" id="mission-cta" data-mission-action="${esc(objective.action)}">${esc(objective.cta)}</button>
    </div>`;

  const cta = el('mission-cta');
  if (cta) cta.onclick = () => runMissionAction(cta.dataset.missionAction).catch(e => showTopAlert('err', errorMessage(e)));
}

async function refreshMissionObjective() {
  if (!S.player) {
    S.missionObjective = null;
    S.missionTargetPlanet = null;
    updateMissionButton();
    if (S.missionOpen) renderMissionDrawer();
    return null;
  }

  const data = await api('GET', '/planets/');
  S.planets = data.planets || [];
  const owned = S.planets.filter(p => p.owner_id === S.player?.id);
  if (owned.length === 0) {
    S.missionObjective = null;
    S.missionTargetPlanet = null;
    updateMissionButton();
    if (S.missionOpen) renderMissionDrawer();
    return null;
  }

  if (owned.length === 1) {
    const base = owned.find(p => p.is_capital) || owned[0];
    const planet = await api('GET', `/planets/${base.id}`).catch(() => base);
    const shipHere = shipAtPlanet(S.ship, planet);
    const [planetItems, shipItems] = await Promise.all([
      getPlanetInventory(planet.id),
      S.ship?.id ? getShipInventory(S.ship.id) : Promise.resolve([]),
    ]);
    S.missionTargetPlanet = planet;
    S.missionObjective = firstObjectiveState(planet, owned.length, shipHere, planetItems, shipItems);
  } else {
    // Post-tutorial: while still under novice protection, guide defensive setup.
    S.missionTargetPlanet = owned.find(p => p.is_capital) || owned[0];
    S.missionObjective = S.player?.novice_protected ? defenderObjectiveState(owned, S.ship) : null;
  }

  maybeCelebrateOnboardingComplete();
  updateMissionButton();
  if (S.missionOpen) renderMissionDrawer();
  return S.missionObjective;
}

async function openMissionDrawer({ refresh = true } = {}) {
  if (!S.player) return;
  S.missionOpen = true;
  el('mission-drawer')?.classList.add('open');
  if (refresh) {
    renderMissionLoading();
    try {
      await refreshMissionObjective();
    } catch (e) {
      const body = el('mission-body');
      if (body) body.innerHTML = `<div class="mission-empty">${esc(errorMessage(e))}</div>`;
    }
  } else {
    renderMissionDrawer();
  }
}

function closeMissionDrawer() {
  S.missionOpen = false;
  el('mission-drawer')?.classList.remove('open');
}

async function runMissionAction(action) {
  if (!action) return;
  api('POST', '/events', { event_type: 'objective_cta' }).catch(() => {});
  closeMissionDrawer();
  const [kind] = action.split(':');

  if (kind === 'map') {
    navigate('map');
    return;
  }
  if (kind === 'ship') {
    navigate('ship');
    return;
  }

  if (!S.missionTargetPlanet) await refreshMissionObjective();
  if (!S.missionTargetPlanet) return;

  S.pendingMissionAction = action;
  navigate('planet', { planet: S.missionTargetPlanet });
}

function pulseMissionTarget(target) {
  if (!target) return;
  target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  target.classList.add('objective-pulse');
  setTimeout(() => target.classList.remove('objective-pulse'), 1400);
}

function completePendingMissionAction() {
  const action = S.pendingMissionAction;
  if (!action) return false;

  const [kind, arg1, arg2] = action.split(':');
  let handled = false;

  if (kind === 'terraform') {
    const value = arg2 === 'increase' ? '1' : '0';
    const btn = document.querySelector(`[data-terraform="${arg1}:${value}"]`);
    pulseMissionTarget(btn);
    handled = !!btn;
  } else if (kind === 'bio') {
    const panel = el('biosphere-panel');
    if (panel) {
      panel.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const buyBtn = arg1
        ? panel.querySelector(`[data-bio-add="${arg1}"]`)
        : panel.querySelector('[data-bio-add]');
      setTimeout(() => pulseMissionTarget(buyBtn), 300);
      handled = true;
    }
  } else if (kind === 'load-balls') {
    const inventory = el('planet-inventory');
    if (inventory) {
      inventory.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const loadTarget = arg1
        ? inventory.querySelector(`[data-item-menu][data-transfer-direction="load"][data-item-id="${arg1}"], [data-direction="load"][data-item-id="${arg1}"]`)
        : null;
      if (loadTarget) pulseMissionTarget(loadTarget);
      handled = true;
    }
  }

  if (handled) S.pendingMissionAction = null;
  return handled;
}

function closeNotifDrawer() {
  S.notifOpen = false;
  el('notif-drawer').classList.remove('open');
}

async function markAllRead() {
  if (!S.player) return;
  await api('POST', `/players/${S.player.id}/notifications/mark-read`);
  S.notifications.forEach(n => n.read = true);
  S.unreadCount = 0;
  updateBell();
  renderNotifList();
}


// ── Transfer modal ─────────────────────────────────────────────────────────────
function openTransfer(ctx) {
  S.transferCtx = ctx;
  el('transfer-title').textContent = ctx.direction === 'load'
    ? `Load: ${ctx.itemName}`
    : `Unload: ${ctx.itemName}`;
  const qtyInput = el('transfer-qty');
  qtyInput.max = ctx.max;
  qtyInput.value = Math.min(1, ctx.max);
  el('transfer-modal').classList.add('open');
}

function closeTransfer() {
  el('transfer-modal').classList.remove('open');
  S.transferCtx = null;
}

async function confirmTransfer() {
  const ctx = S.transferCtx;
  if (!ctx) return;
  const qty = parseInt(el('transfer-qty').value, 10);
  if (!qty || qty < 1) return;
  const path = ctx.direction === 'load'
    ? `/planets/${ctx.planetId}/load-item`
    : `/planets/${ctx.planetId}/unload-item`;
  try {
    await api('POST', path, { ship_id: S.ship.id, item_id: ctx.itemId, quantity: qty });
    closeTransfer();
    if (S.onTransferComplete) await S.onTransferComplete();
  } catch (e) {
    el('transfer-box').insertAdjacentHTML('afterbegin', alert_('err', errorMessage(e)));
  }
}

async function afterLogin({ showCapital = false, showMissionBriefing = false } = {}) {
  _installBackHandler();
  updateAccountMenu();
  await loadShip();
  const capital = await getShipOrbitPlanet(S.ship);
  await loadNotifications();
  await refreshMissionObjective().catch(e => console.warn('refreshMissionObjective:', e));
  startSSE();
  registerPush();
  // During scripted onboarding the Space Map is gated (applyOnboardingGate hides
  // it until beat 3/3), so a reload must land on the capital, not the map.
  const onboarding = !!onboardingStep();
  if ((showCapital || onboarding) && capital) {
    S.currentPlanet = capital;
    navigate('planet', { planet: capital });
  } else if (onboarding) {
    navigate('ship');
  } else {
    navigate('map');
  }
  if (showMissionBriefing) updateMissionButton();
}

async function loadShip() {
  try {
    const data = await api('GET', `/ships/?owner_id=${S.player.id}`);
    const ships = data.ships || [];
    S.ship = syncShipTravelAnimation(ships.length ? ships[0] : null);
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
  const samePosition = p => p && p.x === ship.x && p.y === ship.y && p.z === ship.z;
  if (samePosition(S.currentPlanet)) return S.currentPlanet;

  const known = S.planets.find(samePosition);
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

  try {
    const data = await api('GET', '/planets/');
    S.planets = data.planets || [];
    const planet = S.planets.find(samePosition);
    if (!planet) return null;
    const fresh = await api('GET', `/planets/${planet.id}`).catch(() => planet);
    S.currentPlanet = fresh;
    return fresh;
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

function renderInventoryInlineActions({ hasTransferAction, canTransfer, transferDisabledReason, canEquip, canUse, source }) {
  const buttons = [];
  const isLoad = source === 'planet';
  if (hasTransferAction && canTransfer) {
    buttons.push(`<button type="button" class="btn btn-primary btn-sm inventory-inline-action-btn" data-inventory-action="transfer">${rtsIcon(isLoad ? 'load' : 'unload')} ${isLoad ? 'Load' : 'Unload'}</button>`);
  } else if (hasTransferAction) {
    const actionLabel = isLoad ? 'Load' : 'Unload';
    buttons.push(`<button type="button" class="btn btn-ghost btn-sm inventory-inline-action-btn inventory-inline-action-disabled" disabled title="${esc(transferDisabledReason)}" aria-label="${esc(`${actionLabel} unavailable: ${transferDisabledReason}`)}">${rtsIcon(isLoad ? 'load' : 'unload')} <span>${actionLabel}</span><span class="inventory-action-note">${esc(transferDisabledReason)}</span></button>`);
  }
  if (canEquip) {
    buttons.push(`<button type="button" class="btn btn-primary btn-sm inventory-inline-action-btn" data-inventory-action="equip">${rtsIcon('tool')} Equip</button>`);
  }
  if (canUse) {
    buttons.push(`<button type="button" class="btn btn-primary btn-sm inventory-inline-action-btn" data-inventory-action="use">${rtsIcon('ok')} Use</button>`);
  }
  return buttons.join('');
}

function renderInventoryInlineTransfer({ source, max, targetQty = 0 }) {
  const isLoad = source === 'planet';
  const directionLabel = isLoad ? 'Load' : 'Unload';
  const desiredQty = Math.max(0, Number(targetQty || 0));
  const defaultQty = Math.max(1, Math.min(5, Number(max || 1)));
  const initialQty = desiredQty ? 1 : defaultQty;
  const qtyLabel = desiredQty ? `Take ${fmtNumber(desiredQty)}` : 'Quantity:';
  return `
    <div class="inventory-inline-transfer" aria-label="${directionLabel} quantity">
      <div class="inventory-inline-transfer-row">
        <span class="inventory-inline-transfer-label">${qtyLabel}</span>
        <button type="button" class="btn btn-ghost btn-sm inventory-qty-btn" data-transfer-qty-step="-1" aria-label="Decrease quantity">−</button>
        <span class="inventory-inline-transfer-value" data-transfer-qty-value data-qty="${initialQty}">${fmtNumber(initialQty)}</span>
        <button type="button" class="btn btn-ghost btn-sm inventory-qty-btn" data-transfer-qty-step="1" aria-label="Increase quantity">+</button>
        <button type="button" class="btn btn-ghost btn-sm inventory-qty-max" data-transfer-qty-max>MAX</button>
      </div>
      <div class="inventory-inline-transfer-actions">
        <button type="button" class="btn btn-primary btn-sm inventory-transfer-confirm" data-transfer-confirm>${rtsIcon(isLoad ? 'load' : 'unload')} Confirm ${directionLabel}</button>
        <button type="button" class="btn btn-ghost btn-sm inventory-transfer-cancel" data-transfer-cancel>Cancel</button>
      </div>
    </div>`;
}

function inventoryDestinationSpace(source) {
  if (source === 'planet') {
    if (!S.ship) return null;
    if (S.shipHoldTransferReady === false) return 0;
    const capacity = Number(S.ship?.hold ?? 0);
    return Math.max(0, capacity - Number(S.shipHoldUsed ?? 0));
  }
  if (source === 'ship') {
    if (!S.currentPlanet) return null;
    if (S.planetInventoryTransferReady === false) return 0;
    const capacity = Number(S.currentPlanet?.ball_capacity ?? 0);
    return Math.max(0, capacity - Number(S.planetInventorySummary?.total ?? 0));
  }
  return null;
}

function inventoryTransferMax(item, source) {
  const qty = Math.max(0, Number(item?.quantity || 0));
  const destinationSpace = inventoryDestinationSpace(source);
  return Math.floor(Math.max(0, Math.min(qty, destinationSpace ?? qty)));
}

function inventoryTransferBlockedReason(source) {
  if (source === 'planet') {
    return S.shipHoldTransferReady === false ? 'Cargo unavailable' : 'Cargo full';
  }
  if (source === 'ship') {
    return S.planetInventoryTransferReady === false ? 'Deposit unavailable' : 'Deposit full';
  }
  return 'Unavailable';
}

function renderItemList(items, source, planetId) {
  if (!items.length) return '<div class="empty-muted">EMPTY INVENTORY</div>';
  const sortedItems = [...items].sort((a, b) => {
    const aEquip = source === 'ship' && a.type === 'module' ? 1 : 0;
    const bEquip = source === 'ship' && b.type === 'module' ? 1 : 0;
    if (bEquip !== aEquip) return bEquip - aEquip;

    const aUsable = source === 'ship' && a.usable ? 1 : 0;
    const bUsable = source === 'ship' && b.usable ? 1 : 0;
    if (bUsable !== aUsable) return bUsable - aUsable;

    const qtyDiff = (b.quantity || 0) - (a.quantity || 0);
    if (qtyDiff !== 0) return qtyDiff;

    return String(a.name || '').localeCompare(String(b.name || ''));
  });
  const rows = sortedItems.map(item => {
    const transferMax = inventoryTransferMax(item, source);
    const hasTransferAction = !!planetId;
    const canTransfer = !!planetId && transferMax > 0;
    const transferDisabledReason = hasTransferAction && !canTransfer ? inventoryTransferBlockedReason(source) : '';
    const canEquip = source === 'ship' && item.type === 'module';
    const canUse = source === 'ship' && item.usable;
    const hasActions = hasTransferAction || canEquip || canUse;
    const hasBallIcon = inventoryItemBallColor(item.name);
    const transferTargetQty = canTransfer ? onboardingLoadItemTargetQty(item, source, transferMax) : 0;
    const rowAttrs = hasActions ? `
        role="button"
        tabindex="0"
        aria-expanded="false"
        title="Toggle item actions"
        data-item-menu="1"
        data-item-source="${esc(source)}"
        data-item-id="${item.item_id}"
        data-instance-id="${item.id ?? ''}"
        data-item-name="${esc(item.name)}"
        data-max="${transferMax}"
        data-stack-qty="${item.quantity}"
        data-planet-id="${planetId || ''}"
        data-can-transfer="${canTransfer ? '1' : '0'}"
        data-transfer-blocked-reason="${esc(transferDisabledReason)}"
        data-transfer-direction="${source === 'planet' ? 'load' : 'unload'}"
        data-can-equip="${canEquip ? '1' : '0'}"
        data-can-use="${canUse ? '1' : '0'}"` : '';
    const ballColorAttr = hasBallIcon ? ` data-ball-color="${esc(hasBallIcon)}"` : '';
    return `
      <div class="item-row inventory-item-row${hasActions ? ' item-row-actionable' : ''}"${rowAttrs}${ballColorAttr}>
        <div class="inventory-item-main">
          <span class="item-name ${hasBallIcon ? 'item-name-ball' : ''}">${renderInventoryItemName(item.name)}</span>
          ${item.ship_slot === 'battery' ? `<span class="item-charge chip" title="Stored charge">${rtsIcon('battery')} ${fmtNumber(Math.round(item.stored_energy || 0))}</span>` : ''}
          <span class="item-qty">${fmtNumber(item.quantity)}</span>
          ${hasActions ? '<span class="inventory-item-expand-indicator" aria-hidden="true">▾</span>' : ''}
        </div>
        ${hasActions ? `<div class="inventory-inline-actions" aria-label="Item actions">${renderInventoryInlineActions({ hasTransferAction, canTransfer, transferDisabledReason, canEquip, canUse, source })}</div>` : ''}
        ${canTransfer ? renderInventoryInlineTransfer({ source, max: transferMax, targetQty: transferTargetQty }) : ''}
      </div>
    `;
  }).join('');
  return `
    <div class="inventory-table">
      <div class="inventory-head"><span>Item</span><span>Quantity</span></div>
      ${rows}
    </div>`;
}

function setInventoryRowExpanded(row, expanded) {
  if (!row) return;
  row.classList.toggle('is-expanded', !!expanded);
  row.setAttribute('aria-expanded', expanded ? 'true' : 'false');
  if (!expanded) row.classList.remove('is-transfer-open', 'is-transfer-busy');
}

function toggleInventoryItemMenu(row) {
  if (!row || isOnboardingControlLocked(row)) return;
  const willExpand = !row.classList.contains('is-expanded');
  const container = row.closest('.inventory-table');
  if (container) {
    container.querySelectorAll('.inventory-item-row.is-expanded').forEach(openRow => {
      if (openRow !== row) setInventoryRowExpanded(openRow, false);
    });
  }
  setInventoryRowExpanded(row, willExpand);
  if (willExpand && isOnboardingLoadBallsRow(row) && row.dataset.canTransfer === '1') {
    openInventoryInlineTransfer(row);
    return;
  }
  scheduleMissionObjectiveRender();
}

function getInventoryInlineTransferQty(row) {
  const valueEl = row?.querySelector('[data-transfer-qty-value]');
  const maxQty = parseInt(row?.dataset.max, 10) || 1;
  const rawQty = parseInt(valueEl?.dataset.qty || '1', 10) || 1;
  return Math.max(1, Math.min(maxQty, rawQty));
}

function setInventoryInlineTransferQty(row, qty) {
  const valueEl = row?.querySelector('[data-transfer-qty-value]');
  if (!valueEl) return;
  const maxQty = parseInt(row.dataset.max, 10) || 1;
  const nextQty = Math.max(1, Math.min(maxQty, qty || 1));
  valueEl.dataset.qty = String(nextQty);
  valueEl.textContent = fmtNumber(nextQty);
  if (isOnboardingLoadBallsRow(row)) scheduleMissionObjectiveRender();
}

function stepInventoryInlineTransferQty(row, step) {
  const delta = parseInt(step, 10) || 0;
  if (!delta) return;
  setInventoryInlineTransferQty(row, getInventoryInlineTransferQty(row) + delta);
}

function stopInventoryQtyRepeat(btn) {
  if (!btn) return;
  if (btn._inventoryQtyRepeatDelay) {
    clearTimeout(btn._inventoryQtyRepeatDelay);
    btn._inventoryQtyRepeatDelay = null;
  }
  if (btn._inventoryQtyRepeatInterval) {
    clearInterval(btn._inventoryQtyRepeatInterval);
    btn._inventoryQtyRepeatInterval = null;
  }
  btn.classList.remove('is-repeating');
  if (btn._inventoryQtySuppressTimer) clearTimeout(btn._inventoryQtySuppressTimer);
  btn._inventoryQtySuppressClick = true;
  btn._inventoryQtySuppressTimer = setTimeout(() => {
    btn._inventoryQtySuppressClick = false;
    btn._inventoryQtySuppressTimer = null;
  }, 250);
}

function startInventoryQtyRepeat(row, btn, event) {
  if (!row || !btn || btn.disabled) return;
  if (event.pointerType === 'mouse' && event.button !== 0) return;
  event.preventDefault();
  event.stopPropagation();

  const step = btn.dataset.transferQtyStep;
  stopInventoryQtyRepeat(btn);
  stepInventoryInlineTransferQty(row, step);
  btn._inventoryQtySuppressClick = true;
  btn.classList.add('is-repeating');

  try { btn.setPointerCapture?.(event.pointerId); } catch (_) {}

  const repeat = () => stepInventoryInlineTransferQty(row, step);
  btn._inventoryQtyRepeatDelay = setTimeout(() => {
    repeat();
    btn._inventoryQtyRepeatInterval = setInterval(repeat, 70);
  }, 360);
}

function openInventoryInlineTransfer(row) {
  if (!row || row.dataset.canTransfer !== '1') return;
  const maxQty = parseInt(row.dataset.max, 10) || 1;
  row.classList.add('is-expanded', 'is-transfer-open');
  row.setAttribute('aria-expanded', 'true');
  setInventoryInlineTransferQty(row, onboardingLoadRowTargetQty(row) ? 1 : Math.max(1, Math.min(5, maxQty)));
  scheduleMissionObjectiveRender();
}

async function confirmInventoryInlineTransfer(row) {
  if (!row || row.dataset.canTransfer !== '1' || row.classList.contains('is-transfer-busy')) return;
  const itemId = parseInt(row.dataset.itemId, 10);
  const planetId = parseInt(row.dataset.planetId, 10);
  const qty = getInventoryInlineTransferQty(row);
  const direction = row.dataset.transferDirection;
  const path = direction === 'load'
    ? `/planets/${planetId}/load-item`
    : `/planets/${planetId}/unload-item`;

  row.classList.add('is-transfer-busy');
  try {
    await api('POST', path, { ship_id: S.ship.id, item_id: itemId, quantity: qty });
    row.classList.remove('is-transfer-open');
    if (S.onTransferComplete) await S.onTransferComplete();
  } catch (e) {
    row.classList.remove('is-transfer-busy');
    showTopAlert('err', errorMessage(e));
  }
}

function runInventoryItemAction(row, action, handlers = {}) {
  if (!row || !action) return;
  const itemId = parseInt(row.dataset.itemId, 10);

  if (action === 'transfer' && row.dataset.canTransfer === '1') {
    openInventoryInlineTransfer(row);
    return;
  }

  setInventoryRowExpanded(row, false);

  if (action === 'equip' && row.dataset.canEquip === '1' && handlers.equip) {
    handlers.equip(parseInt(row.dataset.instanceId, 10));
  } else if (action === 'use' && row.dataset.canUse === '1' && handlers.use) {
    handlers.use(itemId);
  }
}

function wireInventoryItemMenus(container, handlers = {}) {
  if (!container) return;
  container.querySelectorAll('[data-item-menu]').forEach(row => {
    row.onclick = e => {
      if (e.target.closest('button, input, a')) return;
      toggleInventoryItemMenu(row);
    };
    row.onkeydown = e => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      if (e.target.closest('button, input, a')) return;
      e.preventDefault();
      toggleInventoryItemMenu(row);
    };
    row.querySelectorAll('[data-inventory-action]').forEach(btn => {
      btn.onclick = e => {
        e.preventDefault();
        e.stopPropagation();
        runInventoryItemAction(row, btn.dataset.inventoryAction, handlers);
      };
    });
    row.querySelectorAll('[data-transfer-qty-step]').forEach(btn => {
      btn.onclick = e => {
        e.preventDefault();
        e.stopPropagation();
        if (btn._inventoryQtySuppressClick) {
          if (btn._inventoryQtySuppressTimer) {
            clearTimeout(btn._inventoryQtySuppressTimer);
            btn._inventoryQtySuppressTimer = null;
          }
          btn._inventoryQtySuppressClick = false;
          return;
        }
        stepInventoryInlineTransferQty(row, btn.dataset.transferQtyStep);
      };
      btn.onpointerdown = e => startInventoryQtyRepeat(row, btn, e);
      btn.onpointerup = () => stopInventoryQtyRepeat(btn);
      btn.onpointercancel = () => stopInventoryQtyRepeat(btn);
      btn.onpointerleave = () => stopInventoryQtyRepeat(btn);
      btn.onlostpointercapture = () => stopInventoryQtyRepeat(btn);
      btn.onblur = () => stopInventoryQtyRepeat(btn);
      btn.oncontextmenu = e => {
        stopInventoryQtyRepeat(btn);
        e.preventDefault();
      };
    });
    const maxBtn = row.querySelector('[data-transfer-qty-max]');
    if (maxBtn) {
      maxBtn.onclick = e => {
        e.preventDefault();
        e.stopPropagation();
        setInventoryInlineTransferQty(row, parseInt(row.dataset.max, 10) || 1);
      };
    }
    const confirmBtn = row.querySelector('[data-transfer-confirm]');
    if (confirmBtn) {
      confirmBtn.onclick = e => {
        e.preventDefault();
        e.stopPropagation();
        confirmInventoryInlineTransfer(row);
      };
    }
    const cancelBtn = row.querySelector('[data-transfer-cancel]');
    if (cancelBtn) {
      cancelBtn.onclick = e => {
        e.preventDefault();
        e.stopPropagation();
        row.classList.remove('is-transfer-open', 'is-transfer-busy');
        scheduleMissionObjectiveRender();
      };
    }
  });
}



function shipCombatPreviewStats(ship) {
  if (!ship) return { powered: false, attack: 0, defense: 0, hp: 0, hull: 0 };
  // Server-computed (game/economy.py) effective stats, so the preview matches the
  // numbers combat resolves with — including orange bonuses and power gating.
  return {
    powered: !!ship.powered,
    attack: ship.effective_attack ?? 0,
    defense: ship.effective_defense ?? 0,
    hp: Number(ship.hp || 0),
    hull: Number(ship.hull || 0),
  };
}

function planetGarrisonStats(planet) {
  const level    = Math.max(0, Number(planet?.level    || 0));
  const stability = Math.max(0, Number(planet?.stability || 0));
  const hp = GARRISON_BASE_HP + level * GARRISON_HP_PER_LEVEL + stability * GARRISON_HP_PER_STABILITY;
  return { powered: true, attack: level, defense: level, hp, hull: hp, level, stability };
}

function clampCombatChance(value) {
  return Math.max(5, Math.min(95, Math.round(value)));
}

function stanceCombatPreviewModifiers(stance) {
  if (stance === 'aggressive') return { damage: 1.3, defense: 0.8, dodge: 0 };
  if (stance === 'defensive') return { damage: 0.8, defense: 1.3, dodge: 0 };
  if (stance === 'evasive') return { damage: 0.85, defense: 1, dodge: 0.25 };
  return { damage: 1, defense: 1, dodge: 0 };
}

function attackSuccessPreview(attacker, target, stance) {
  const mods = stanceCombatPreviewModifiers(stance);
  const attackerHp = Math.max(0, Number(attacker.hp || 0));
  const targetHp = Math.max(0, Number(target.hp || 0));
  const attackerAttack = Math.max(0, Number(attacker.attack || 0) * mods.damage);
  const attackerDefense = Math.max(0, Number(attacker.defense || 0) * mods.defense);
  const targetAttack = Math.max(0, Number(target.attack || 0));
  const targetDefense = Math.max(0, Number(target.defense || 0));

  if (!attackerHp || !targetHp) {
    return { label: 'UNKNOWN', tone: 'unknown', detail: 'Missing hull data' };
  }

  const damageToTarget = Math.max(1, Math.round(attackerAttack - targetDefense));
  const rawDamageToAttacker = Math.max(1, Math.round(targetAttack - attackerDefense));
  const damageToAttacker = Math.max(1, Math.round(rawDamageToAttacker * (1 - mods.dodge)));
  const roundsToWin = Math.ceil(targetHp / damageToTarget);
  const roundsToLose = targetAttack <= 0 ? Infinity : Math.ceil(attackerHp / damageToAttacker);

  let chance;
  if (roundsToLose === Infinity) {
    chance = attackerAttack <= 0 ? 50 : 92;
  } else {
    const roundMargin = roundsToLose - roundsToWin;
    const powerRatio = (attackerAttack + attackerDefense + attackerHp / 10 + 1) / (targetAttack + targetDefense + targetHp / 10 + 1);
    chance = 50 + (roundMargin * 12) + ((powerRatio - 1) * 18);
  }

  const pct = clampCombatChance(chance);
  const tone = pct >= 70 ? 'good' : pct >= 45 ? 'even' : 'bad';
  return {
    label: `~${pct}%`,
    tone,
    detail: `Est. ${roundsToWin} round${roundsToWin === 1 ? '' : 's'} to win${roundsToLose === Infinity ? '' : ` / ${roundsToLose} to lose`}`,
  };
}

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
  warnings = [],
  errorLabel = 'Action failed',
}, onConfirm) {
  const modal = el('attack-preview-modal');
  const titleEl = el('attack-preview-title');
  const body = el('attack-preview-body');
  const confirmBtn = el('attack-preview-confirm');
  const cancelBtn = el('attack-preview-cancel');
  if (!modal || !body || !confirmBtn || !cancelBtn) {
    onConfirm?.(null, () => {});
    return;
  }

  if (titleEl) titleEl.textContent = title;
  confirmBtn.textContent = confirmLabel;
  confirmBtn.className = `btn ${confirmClass} attack-preview-confirm`;

  const attacker = shipCombatPreviewStats(S.ship);
  const stance = S.ship?.stance || 'neutral';
  const stanceLabel = STANCE_LABELS[stance] || 'Neutral';
  const attackerHp = attacker.hull > 0 ? `${fmtNumber(attacker.hp)}/${fmtNumber(attacker.hull)}` : (attacker.hp || '?');
  const targetHp = targetStats?.hull > 0 ? `${fmtNumber(targetStats.hp)}/${fmtNumber(targetStats.hull)}` : (targetStats?.hp || '?');
  const resolvedSuccess = success || attackSuccessPreview(attacker, targetStats || {}, stance);
  const warningHtml = warnings.map(w => `<div class="attack-preview-warning">${esc(w)}</div>`).join('');
  const renderedTargetRows = targetRows.length ? targetRows : [
    ['Hull', targetHp],
    ['Attack', targetStats?.attack ?? 0],
    ['Defense', targetStats?.defense ?? 0],
    ['Power', targetStats?.powered ? 'ON' : 'UNKNOWN/OFF'],
  ];

  body.innerHTML = `
    <div class="attack-preview-panel">
      <div class="attack-preview-target">
        <div class="attack-preview-name">${esc(targetName)}</div>
        <div class="attack-preview-owner">Owner: ${esc(targetOwner)}</div>
      </div>
      <div class="attack-preview-grid">
        <div class="attack-preview-side">
          <div class="attack-preview-side-title">Your ship</div>
          <div class="attack-preview-stat"><span>Hull</span><strong>${attackerHp}</strong></div>
          <div class="attack-preview-stat"><span>Attack</span><strong>${attacker.attack}</strong></div>
          <div class="attack-preview-stat"><span>Defense</span><strong>${attacker.defense}</strong></div>
          <div class="attack-preview-stat"><span>Stance</span><strong>${esc(stanceLabel)}</strong></div>
        </div>
        <div class="attack-preview-vs">VS</div>
        <div class="attack-preview-side">
          <div class="attack-preview-side-title">${esc(targetSideTitle)}</div>
          ${renderedTargetRows.map(([label, value]) => `<div class="attack-preview-stat"><span>${esc(label)}</span><strong>${esc(value)}</strong></div>`).join('')}
        </div>
      </div>
      <div class="attack-preview-success attack-preview-success-${resolvedSuccess.tone}">
        <span>Success chance</span>
        <strong>${resolvedSuccess.label}</strong>
      </div>
      ${warningHtml}
    </div>
  `;

  const close = () => {
    modal.classList.remove('open');
    document.removeEventListener('keydown', onKey);
    confirmBtn.onclick = null;
    cancelBtn.onclick = null;
  };
  const onKey = e => {
    if (e.key === 'Escape') close();
  };

  cancelBtn.onclick = close;
  confirmBtn.onclick = async e => {
    e.preventDefault();
    try {
      await onConfirm?.(confirmBtn, close);
      close();
    } catch (err) {
      showTopAlert('err', errorMessage(err, errorLabel));
    }
  };
  document.addEventListener('keydown', onKey);
  modal.classList.add('open');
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
    targetRows: [
      ['Garrison HP', `${fmtNumber(target.hp)}/${fmtNumber(target.hull)}`],
      ['Attack', fmtNumber(target.attack)],
      ['Defense', fmtNumber(target.defense)],
    ],
    warnings: [],
    errorLabel: 'Conquest failed',
  }, onConfirm);
}

function openCombatResultModal({ title = 'BATTLE RESULT', tone = 'even', outcomeLabel = '', rows = [], loot = null } = {}) {
  const modal = el('combat-result-modal');
  const titleEl = el('combat-result-title')?.querySelector('.rts-modal-title-text') || el('combat-result-title');
  const body = el('combat-result-body');
  const closeBtn = el('combat-result-close');
  if (!modal || !body || !closeBtn) return;

  if (titleEl) titleEl.textContent = title;

  const rowsHtml = rows.map(([label, value]) =>
    `<div class="attack-preview-stat"><span>${esc(label)}</span><strong>${esc(value)}</strong></div>`).join('');
  let lootHtml = '';
  if (loot) {
    const lootText = loot.length
      ? loot.map(it => `${fmtNumber(it.quantity)}x ${it.item_name}`).join(', ')
      : 'nothing';
    lootHtml = `<div class="attack-preview-stat"><span>Loot</span><strong>${esc(lootText)}</strong></div>`;
  }

  body.innerHTML = `
    <div class="attack-preview-panel">
      <div class="attack-preview-success attack-preview-success-${tone}">
        <strong>${esc(outcomeLabel)}</strong>
      </div>
      ${rowsHtml}
      ${lootHtml}
    </div>
  `;

  const close = () => {
    modal.classList.remove('open');
    document.removeEventListener('keydown', onKey);
    closeBtn.onclick = null;
    modal.onclick = null;
  };
  const onKey = e => {
    if (e.key === 'Escape') close();
  };

  closeBtn.onclick = close;
  modal.onclick = e => {
    if (e.target === modal) close();
  };
  document.addEventListener('keydown', onKey);
  modal.classList.add('open');
}

// First-voyage finale: a one-time emotional payoff when the scripted onboarding
// completes. Static content lives in index.html (#onboarding-complete-modal).
function openOnboardingCompleteModal() {
  playUiSound('mission');
  const modal = el('onboarding-complete-modal');
  if (!modal) return;
  const closeBtn = el('onboarding-complete-close');
  const close = () => {
    modal.classList.remove('open');
    document.removeEventListener('keydown', onKey);
    if (closeBtn) closeBtn.onclick = null;
    modal.onclick = null;
  };
  const onKey = e => {
    if (e.key === 'Escape' || e.key === 'Enter') close();
  };
  if (closeBtn) closeBtn.onclick = close;
  modal.onclick = e => {
    if (e.target === modal) close();
  };
  document.addEventListener('keydown', onKey);
  modal.classList.add('open');
}

function openAttackResultModal(r, targetName = 'target') {
  const won = r.attacker_wins;
  const rows = [
    ['Result', won ? 'Victory' : 'Defeat'],
    ['Rounds', fmtNumber(r.fight_rounds)],
    ['Damage dealt', fmtNumber(r.dmg_to_target)],
    ['Damage taken', fmtNumber(r.dmg_to_attacker)],
  ];
  if (S.ship?.hull > 0) rows.push(['Your ship HP', `${fmtNumber(S.ship.hp)}/${fmtNumber(S.ship.hull)}`]);
  openCombatResultModal({
    title: 'BATTLE RESULT',
    tone: won ? 'good' : 'bad',
    outcomeLabel: `${won ? 'Victory' : 'Defeat'} vs ${targetName}`,
    rows,
    loot: r.boarded ? (r.loot || []) : null,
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

function syncShipTravelAnimation(ship) {
  if (!ship) return null;
  const now = serverNowEpoch();
  if (ship.arrival_epoch_seconds === 0) {
    if (S.travelAnim?.shipId === ship.id) S.travelAnim = null;
  } else if (!activeTravelAnim(ship)) {
    if (S.travelAnim?.shipId === ship.id) S.travelAnim = null;
    if (!S.travelAnim) S.travelAnim = createTravelAnim(ship, Math.max(1, ship.arrival_epoch_seconds - now));
  }
  return ship;
}

export {
  S, api, errorMessage, serverNowEpoch, shipEtaSecs, fmtNumber, formatLoot, ts, eta, clamp01, sleep,
  refreshShipArrival, refreshShipHop, shipAtDestination, shipVisuallyArrived,
  shipVisuallyTraveling, shipAtNode, shipAtPlanet, createTravelAnim,
  activeTravelAnim, travelAnimComplete, startEtaTimer, coords, shipDestLabel, shipDestName,
  ownerName, ownerLabel, row, etaRow, capitalBadge,
  withBtn, withScreen, playerColor, el, main,
  esc, spinner, alert_, showTopAlert, clearTopAlert, playUiSound, playMusic, updateSoundButton, updateMusicButton, toggleSound, toggleMusic,
  saveAuth, logout, updateAccountMenu, toggleAccountMenu, closeAccountMenu,
  sortPlanets, register, navigate, navigateBack,
  openNotifDrawer, closeNotifDrawer, markAllRead,
  updateMissionButton, refreshMissionObjective, openMissionDrawer,
  closeMissionDrawer, runMissionAction, completePendingMissionAction,
  openTransfer, closeTransfer, confirmTransfer,
  afterLogin, loadShip, getShipOrbitPlanet, safeFetch,
  getShipInventory, getPlanetInventory, renderItemList, getDetectedShips,
  wireInventoryItemMenus, openAttackPreviewModal, openConquerPreviewModal,
  openAttackResultModal, openConquerResultModal, openOnboardingCompleteModal,
  syncShipTravelAnimation, onSSEEvent,
  BIO_TYPES, BIO_TYPE_LABELS, BIO_TYPE_OPTIONS,
  SHIP_SLOTS, SHIP_SLOT_LABELS, SHIP_SLOT_OPTIONS,
  GAME, loadGameConfig, PLAYER_COLORS,
  rtsIcon, ballColorSwatch, ballColorEmoji, ballQty, ballEtaToAfford,
  SHIP_ARRIVAL_POLL_ATTEMPTS, TOP_ALERT_DURATION_MS,
  STANCE_LABELS,
};
