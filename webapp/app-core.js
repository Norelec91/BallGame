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
  missionObjective: null,
  missionTargetPlanet: null,
  doronzoStatus: null,
  pendingOnboardingModalObjective: null,
  pendingOnboardingModalRoute: null,
  onboardingModalGestureArmed: false,
  firstVoyageTargetNodeId: null,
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
const BIO_TYPES = ['grass', 'plant', 'tree', 'herbivore', 'carnivore'];
const BIO_TYPE_LABELS = { grass: 'Grass', plant: 'Plant', tree: 'Tree', herbivore: 'Herbivore', carnivore: 'Carnivore' };
const BIO_TYPE_OPTIONS = BIO_TYPES.map(v => ({ value: v, label: BIO_TYPE_LABELS[v] }));
const FIRST_OBJECTIVE_LOAD_TARGET = 3600;  // matches CLAIM_RED_BALL_COST: load the harvest needed to claim the colony
const FIRST_OBJECTIVE_CLIMATE_TARGET_LEVEL = 1;
const FIRST_OBJECTIVE_BIO_TARGET_LEVEL = 1;
const FIRST_OBJECTIVE_CLIMATE_RANGES = {
  1: { min: 9, max: 89 },
  2: { min: 19, max: 79 },
  3: { min: 29, max: 69 },
  4: { min: 39, max: 59 },
  5: { min: 49, max: 51 },
};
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
// Ambient soundtrack: every audio file in webapp/sounds/music/ is a rotation track.
// The list is fetched once from the backend (which lists that folder), then the
// tracks rotate endlessly, advancing to the next on `ended`. Add or remove a file
// in that folder to change the rotation — no code change needed. The list is
// shuffled once per page load so the rotation order varies between sessions.
let _ambientMusic = null;
let _ambientTracks = null;          // null = not loaded yet; [] = loaded, none found
let _ambientTracksPromise = null;
let _ambientTrackIndex = 0;
let _musicResumeAfterFocus = false;
let _musicUnlockArmed = false;
// Fisher–Yates in-place shuffle, returning the same array for convenience.
function _shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}
function _loadAmbientTracks() {
  if (_ambientTracksPromise) return _ambientTracksPromise;
  _ambientTracksPromise = api('GET', '/config/music-tracks')
    .then(list => { _ambientTracks = Array.isArray(list) ? _shuffle(list.slice()) : []; return _ambientTracks; })
    .catch(() => { _ambientTracks = []; return _ambientTracks; });
  return _ambientTracksPromise;
}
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
function _gameHasAudioFocus() {
  return document.visibilityState !== 'hidden' && document.hasFocus();
}
function _pauseMusic(reset = false) {
  if (!_ambientMusic) return;
  try {
    _ambientMusic.pause();
    if (reset) _ambientMusic.currentTime = 0;
  } catch (_) {}
}
function _armMusicUnlockRetry() {
  if (_musicUnlockArmed) return;
  _musicUnlockArmed = true;
  const retry = () => {
    document.removeEventListener('pointerdown', retry, true);
    document.removeEventListener('touchstart', retry, true);
    document.removeEventListener('keydown', retry, true);
    _musicUnlockArmed = false;
    if (S.musicEnabled && _gameHasAudioFocus()) startGameMusic();
  };
  document.addEventListener('pointerdown', retry, { once: true, capture: true });
  document.addEventListener('touchstart', retry, { once: true, capture: true });
  document.addEventListener('keydown', retry, { once: true, capture: true });
}
function _handleMusicPlayBlocked() {
  if (!S.musicEnabled || !_gameHasAudioFocus()) return;
  _armMusicUnlockRetry();
}
function _playMusicAudio(audio) {
  if (!_gameHasAudioFocus()) {
    _musicResumeAfterFocus = true;
    _pauseMusic(false);
    return;
  }
  audio.play().catch(_handleMusicPlayBlocked);
}
function playMusic(name = 'ambient') {
  if (!S.musicEnabled) {
    stopMusic();
    return;
  }
  if (name !== 'ambient') return;
  if (!_gameHasAudioFocus()) {
    _musicResumeAfterFocus = true;
    _pauseMusic(false);
    return;
  }
  if (!_ambientTracks) {
    // Track list not loaded yet: fetch the folder listing, then retry once.
    _loadAmbientTracks().then(() => { if (S.musicEnabled && _gameHasAudioFocus()) playMusic(name); });
    return;
  }
  if (_ambientTracks.length === 0) return;
  try {
    if (!_ambientMusic) {
      _ambientTrackIndex %= _ambientTracks.length;
      _ambientMusic = new Audio(_soundUrl('music/' + _ambientTracks[_ambientTrackIndex]));
      _ambientMusic.preload = 'auto';
      _ambientMusic.volume = 0.42;
      // Advance to the next track when the current one ends, wrapping back to the start.
      _ambientMusic.onended = () => {
        _ambientTrackIndex = (_ambientTrackIndex + 1) % _ambientTracks.length;
        _ambientMusic.src = _soundUrl('music/' + _ambientTracks[_ambientTrackIndex]);
        _playMusicAudio(_ambientMusic);
      };
    }
    if (_ambientMusic.paused) _playMusicAudio(_ambientMusic);
  } catch (_) {}
}
function stopMusic() {
  _musicResumeAfterFocus = false;
  _pauseMusic(true);
}
function startGameMusic() {
  if (!S.musicEnabled) {
    stopMusic();
    return;
  }
  if (!_gameHasAudioFocus()) {
    _musicResumeAfterFocus = true;
    _pauseMusic(false);
    return;
  }
  playMusic();
}
function handleMusicFocusChange() {
  if (!S.musicEnabled) return;
  if (!_gameHasAudioFocus()) {
    const playing = _ambientMusic && !_ambientMusic.paused && !_ambientMusic.ended;
    if (playing) _musicResumeAfterFocus = true;
    _pauseMusic(false);
    return;
  }
  if (_musicResumeAfterFocus) {
    _musicResumeAfterFocus = false;
    startGameMusic();
  }
}
document.addEventListener('visibilitychange', handleMusicFocusChange);
window.addEventListener('blur', handleMusicFocusChange);
window.addEventListener('focus', () => setTimeout(handleMusicFocusChange, 0));
window.addEventListener('pagehide', handleMusicFocusChange);
window.addEventListener('pageshow', () => setTimeout(handleMusicFocusChange, 0));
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
  safeSetItem('sound_enabled', S.soundEnabled ? '1' : '0');
  updateSoundButton();
  if (S.soundEnabled) playUiSound('confirm');
}
function toggleMusic() {
  S.musicEnabled = !S.musicEnabled;
  safeSetItem('music_enabled', S.musicEnabled ? '1' : '0');
  updateMusicButton();
  if (S.musicEnabled) startGameMusic();
  else stopMusic();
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

// Mutating requests are smoothed client-side so a user mashing a button cannot
// spam the server: identical in-flight mutations share one request (dedup), and
// distinct mutations are serialized in order so they never overlap. There is no
// fixed delay between them by default (MIN_MUTATION_INTERVAL_MS = 0) — the server's
// token bucket is the authoritative rate limit; raise the constant to reintroduce a
// minimum spacing. Reads (GET) are never delayed and may still run in parallel.
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const MIN_MUTATION_INTERVAL_MS = 0;
const _inFlightMutations = new Map();    // key -> Promise, collapses duplicate clicks
let _mutationChain = Promise.resolve();  // serializes mutations in order (no overlap)
let _lastMutationAt = 0;

async function _rawApi(method, path, body) {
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

function api(method, path, body) {
  if (!MUTATING_METHODS.has(method.toUpperCase())) {
    return _rawApi(method, path, body);
  }

  const key = `${method.toUpperCase()} ${path} ${body === undefined ? '' : JSON.stringify(body)}`;
  const existing = _inFlightMutations.get(key);
  if (existing) return existing;  // identical mutation already in flight — reuse it

  const send = _mutationChain.then(async () => {
    const wait = MIN_MUTATION_INTERVAL_MS - (Date.now() - _lastMutationAt);
    if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
    _lastMutationAt = Date.now();
    return _rawApi(method, path, body);
  });
  // Keep the chain advancing whether the request succeeds or fails, but do not let
  // the chain swallow the caller's error.
  _mutationChain = send.then(() => {}, () => {});
  const tracked = send.finally(() => { _inFlightMutations.delete(key); });
  _inFlightMutations.set(key, tracked);
  return tracked;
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

function shipDestName(ship) {
  if (!ship) return '';
  return ship.destination_node?.name || ship.dest_node?.name || ship.destination?.name || ship.dest_name || '';
}

function shipDestLabel(ship) {
  const name = shipDestName(ship);
  return name ? esc(name) : 'Unclaimed planet';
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
// Player colors: deterministic and perceptually spaced via OKLCH (perceptually ~uniform, unlike
// HSL where equal hue steps don't look equal). The id is spread around the FULL hue wheel by the
// golden ratio (consecutive ids land far apart), with lightness from a second, uncorrelated
// low-discrepancy sequence — so colors spread well in the OKLCH lightness x hue plane. No hue is
// reserved: the route preview and on-path highlights are drawn in the player's own color (see
// app-map.js), so player colors no longer compete with the UI accent/warn. Chroma is pushed to the
// sRGB gamut boundary per color (binary search) for maximum vividness without out-of-gamut
// clamping. Memoized per id (the gamut search isn't free). With ~1000 players some pairs are still
// perceptually close — this maximizes separation, not uniqueness (the gamut holds only so many).
const _PLAYER_HUE_BANDS = (() => {
  const exclude = [];   // no reserved hues: route/highlights use the player's own color instead
  const allowed = [];
  let prev = 0;
  for (const [s, e] of exclude) { if (s > prev) allowed.push([prev, s]); prev = e; }
  if (prev < 360) allowed.push([prev, 360]);
  const span = allowed.reduce((a, [s, e]) => a + (e - s), 0);
  return { allowed, span };
})();
function _playerHue(t) {                      // t in [0,1) -> OKLCH hue in an allowed band
  let x = t * _PLAYER_HUE_BANDS.span;
  for (const [s, e] of _PLAYER_HUE_BANDS.allowed) { const w = e - s; if (x < w) return s + x; x -= w; }
  return _PLAYER_HUE_BANDS.allowed[0][0];
}
function _oklchLinRgb(L, C, H) {               // OKLCH -> linear sRGB (Bjorn Ottosson's OKLab)
  const a = C * Math.cos(H * Math.PI / 180), b = C * Math.sin(H * Math.PI / 180);
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
  const l = l_ * l_ * l_, m = m_ * m_ * m_, s = s_ * s_ * s_;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  ];
}
function _inGamut(rgb) { const e = 1e-4; return rgb.every(v => v >= -e && v <= 1 + e); }
function _oklchToHex(L, C, H) {
  const g2s = c => { c = Math.min(1, Math.max(0, c)); return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055; };
  const f = v => Math.round(g2s(v) * 255).toString(16).padStart(2, '0');
  const [r, g, b] = _oklchLinRgb(L, C, H);
  return `#${f(r)}${f(g)}${f(b)}`;
}
function _oklchMaxChroma(L, H) {               // largest in-gamut chroma at this L,H (the gamut edge)
  let lo = 0, hi = 0.5;
  for (let i = 0; i < 18; i++) { const c = (lo + hi) / 2; if (_inGamut(_oklchLinRgb(L, c, H))) lo = c; else hi = c; }
  return lo;
}
function _oklchCuspL(H) {                       // lightness where this hue is most chromatic (its neon point)
  let bestL = 0.7, bestC = -1;
  for (let L = 0.40; L <= 0.92; L += 0.02) { const c = _oklchMaxChroma(L, H); if (c > bestC) { bestC = c; bestL = L; } }
  return bestL;
}
const _playerColorCache = {};
function playerColor(ownerId) {
  const id = (ownerId >>> 0);
  let hex = _playerColorCache[id];
  if (hex) return hex;
  const H = _playerHue((id * 0.6180339887498949) % 1);          // golden-ratio hue spread
  // Sit at the hue's gamut cusp (its most chromatic lightness) = the most neon color sRGB can show
  // for that hue, with a small lightness wobble for a second distinctness axis (stays near-max C).
  const L = _oklchCuspL(H) + (((id * 0.4142135623730951) % 1) - 0.5) * 0.08;
  hex = _oklchToHex(L, _oklchMaxChroma(L, H), H);
  _playerColorCache[id] = hex;
  return hex;
}
function el(id) { return document.getElementById(id); }
function main() { return el('main'); }


const DEFAULT_STANCE = 'defensive';

const STANCE_LABELS = {
  aggressive: 'Aggressive',
  defensive:  'Defensive',
  evasive:    'Evasive',
};

// Short per-stance combat bonus, mirrors game/combat.py _STANCE_MULTIPLIERS / dodge chance.
const STANCE_BONUS_LABELS = {
  aggressive: '+30% ATTACK / -20% DEFENSE',
  defensive:  '-20% ATTACK / +30% DEFENSE',
  evasive:    '-15% ATTACK / 25% dodge',
};

const STANCE_ORDER = ['aggressive', 'defensive', 'evasive'];

function nextStance(current) {
  const idx = STANCE_ORDER.indexOf(current);
  if (idx < 0) return DEFAULT_STANCE;
  return STANCE_ORDER[(idx + 1) % STANCE_ORDER.length];
}

// Combat-stance toggle for the player's OWN ship, shared by the ship recon view's ATTACK
// section and the planet detail's CONQUER section. `id`/`labelId` must be unique within the
// rendered view; the button reuses the .stance-btn styling (per-stance colored borders). The
// per-stance combat bonus is shown on a second line under the stance name.
function stanceButtonHtml(id, labelId, extraStyle = 'margin-top:8px') {
  const stance = S.ship?.stance || DEFAULT_STANCE;
  const style = extraStyle ? ` style="${extraStyle}"` : '';
  return `<button class="btn btn-ghost stance-btn" id="${id}" type="button" data-stance="${stance}" title="Set combat stance"${style}><span class="stance-btn-name">STANCE: <strong id="${labelId}">${STANCE_LABELS[stance] || STANCE_LABELS[DEFAULT_STANCE]}</strong></span><span class="stance-bonus">${STANCE_BONUS_LABELS[stance] || STANCE_BONUS_LABELS[DEFAULT_STANCE]}</span></button>`;
}

function wireStanceButton(id, labelId) {
  const stanceBtn = el(id);
  if (!stanceBtn) return;
  const refresh = () => {
    const stance = S.ship?.stance || DEFAULT_STANCE;
    const label = STANCE_LABELS[stance] || STANCE_LABELS[DEFAULT_STANCE];
    const lbl = el(labelId);
    if (lbl) lbl.textContent = label;
    const bonusEl = stanceBtn.querySelector('.stance-bonus');
    if (bonusEl) bonusEl.textContent = STANCE_BONUS_LABELS[stance] || STANCE_BONUS_LABELS[DEFAULT_STANCE];
    stanceBtn.dataset.stance = stance;
    stanceBtn.title = `Toggle combat stance: ${label}`;
  };
  refresh();
  stanceBtn.onclick = () => {
    if (!S.ship?.id) {
      showTopAlert('err', 'No active ship');
      return;
    }
    withBtn(stanceBtn, async () => {
      const next = nextStance(S.ship.stance);
      await api('POST', `/ships/${S.ship.id}/set-stance`, { stance: next });
      S.ship.stance = next;
      refresh();
    });
  };
}

// Garrison HP scales with planet level (1000 * level) plus a base home-turf bonus
// of one level's worth; attack/defense get +GARRISON_ATK_DEF_BONUS. A level L planet
// defends with HP 1000 * (L + 1) and attack/defense L + 1.
const GARRISON_BASE_HP          = 1000;
const GARRISON_HP_PER_LEVEL     = 1000;
const GARRISON_HP_PER_STABILITY = 0;
const GARRISON_ATK_DEF_BONUS    = 1;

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
  safeSetItem('auth_token', token);
  safeSetItem('player', JSON.stringify(player));
  updateAccountMenu();
}

function updateStoredPlayer(data) {
  if (!S.player || !data || S.player.id !== data.id) return;
  Object.assign(S.player, data);
  safeSetItem('player', JSON.stringify(S.player));
  updateAccountMenu();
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
  localStorage.removeItem('auth_token');
  localStorage.removeItem('player');
  if (S.sseSource) { S.sseSource.close(); S.sseSource = null; }
  el('tab-bar').style.display = 'none';
  closeAccountMenu();
  updateAccountMenu();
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
  if (account) account.style.display = loggedIn ? 'block' : 'none';
  if (bell) bell.style.display = loggedIn ? 'inline-flex' : 'none';
  if (!loggedIn) closeAccountMenu();
  refreshOnboardingChrome();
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
  closeOnboardingViewModalsOutsideRoute(route);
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

function updateTopbarShipStats() {
  const s = S.ship;
  const hullEl = el('topbar-hull-text');
  const energyEl = el('topbar-energy-text');
  if (hullEl) {
    hullEl.textContent = s ? `${fmtNumber(Math.round(s.hp || 0))} / ${fmtNumber(s.hull || 0)}` : '';
  }
  if (energyEl) {
    if (s && s.battery_capacity > 0) {
      energyEl.textContent = `${fmtNumber(Math.round(s.energy || 0))} / ${fmtNumber(s.battery_capacity)}`;
    } else if (s) {
      energyEl.textContent = `${fmtNumber(Math.round(s.energy || 0))} / 0`;
    } else {
      energyEl.textContent = '';
    }
  }
}

// Live energy projection. Ship energy regenerates/drains continuously server-side, but off the
// ship screen the topbar only learns the new value from the 30s tick SSE or an explicit reload —
// so it looks frozen between ticks. We project it client-side from the last authoritative snapshot
// (re-anchored on loadShip and on the SSE 'ship' event), keeping the topbar live on every screen.
// The ship screen runs its own vitals timer that owns projection while it is open, so this global
// one steps aside there. hp does not passively regenerate, so only energy is projected.
let _energyAnchor = null;          // { shipId, base, atMs, ratePerSec, cap }
let _energyProjectionTimer = null;

function _shipEnergyRatePerSec(s) {
  const moving = shipVisuallyTraveling(s) && !s.paused_epoch_seconds;
  const consumption = moving ? (s.energy_consumption_moving ?? 0) : (s.energy_consumption_idle ?? 0);
  return (s.generator_production ?? 0) - consumption;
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
  const elapsed = (Date.now() - a.atMs) / 1000;
  s.energy = Math.round(Math.max(0, Math.min(a.cap, a.base + a.ratePerSec * elapsed)));
  updateTopbarShipStats();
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
  // Named event: planet state change from tick / claim
  src.addEventListener('planet', (e) => {
    const data = JSON.parse(e.data);
    const idx = S.planets.findIndex(p => p.id === data.id);
    if (idx !== -1) Object.assign(S.planets[idx], data);
    if (S.currentPlanet?.id === data.id) Object.assign(S.currentPlanet, data);
    (_sseHandlers['planet'] || []).forEach(fn => fn(data));
    if (S.missionObjective) refreshMissionObjective().catch(() => {});
  });
  // Named event: ship state change from tick
  src.addEventListener('ship', (e) => {
    const data = JSON.parse(e.data);
    if (S.ship?.id === data.id) {
      S.ship = syncShipTravelAnimation({ ...S.ship, ...data });
      updateTopbarShipStats();
      anchorShipEnergy();
      (_sseHandlers['ship'] || []).forEach(fn => fn(data));
      if (S.missionObjective) refreshMissionObjective().catch(() => {});
    } else {
      (_sseHandlers['foreign_ship'] || []).forEach(fn => fn(data));
    }
  });
  // Named event: player profile / onboarding state updated.
  src.addEventListener('player', (e) => {
    const data = JSON.parse(e.data);
    const wasOnboardingComplete = onboardingIsComplete();
    if (S.player?.id === data.id) updateStoredPlayer(data);
    (_sseHandlers['player'] || []).forEach(fn => fn(data));
    const onboardingChanged = Object.keys(data || {}).some(k => k.startsWith('onboarding_'));
    if ((!wasOnboardingComplete && onboardingIsComplete()) || (onboardingChanged && S.missionObjective)) {
      refreshMissionObjective().catch(() => {});
    }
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

// Re-apply onboarding gating and objective focus after relevant state changes.
function refreshOnboardingChrome() {
  applyOnboardingGate();
  renderMissionObjectiveBar();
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

// Hard-gate during the scripted first 10 minutes: hide Forge and My Planets until
// the 4-beat onboarding completes. Space Map stays hidden until the active step
// needs it, because onboarding now guides the player by highlighting real controls.
function onboardingStep() {
  const o = S.missionObjective;
  return (o && typeof o.step === 'string' && o.step.endsWith('/4')) ? o.step : null;
}

function isOnboardingObjective(objective = S.missionObjective) {
  return !!(objective && typeof objective.step === 'string' && objective.step.endsWith('/4'));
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
  const allowMap = step === '4/4' || actionKind === 'map';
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

// Fire the first-voyage celebration exactly once, on the 4/4 -> done transition.
// firstObjectiveState only returns null after the player claims the colony (owned
// count leaves 1), so a cleared objective that was just at '4/4' is an unambiguous win.
function maybeCelebrateOnboardingComplete() {
  const step = onboardingStep();
  if (step) { S.lastOnboardingStep = step; return; }
  if (S.lastOnboardingStep === '4/4' && S.player) {
    const key = `onboardingComplete:${S.player.id}`;
    if (!localStorage.getItem(key)) {
      safeSetItem(key, '1');
      openOnboardingCompleteModal();
    }
  }
  S.lastOnboardingStep = null;
}

function renderMissionObjectiveBar() {
  const bar = el('mission-objective-bar');
  if (!bar) return;
  // The standalone objective pill was removed: only the scripted onboarding uses an
  // objective now, and it guides the player via on-screen focus rather than this bar.
  // Keep the (always-empty) bar element so this hook can still drive onboarding focus.
  bar.classList.remove('active');
  bar.innerHTML = '';
  clearInlineOnboardingObjective();
  const objective = S.player && S.route !== 'login' ? S.missionObjective : null;
  applyOnboardingFocus(isOnboardingObjective(objective) ? objective : null);
}

function clearInlineOnboardingObjective() {
  const existing = el('mission-objective-inline');
  existing?.remove();
}

function clearOnboardingFocus() {
  restoreOnboardingControlLocks();
  document.body.classList.remove('onboarding-focus-active');
  document.body.removeAttribute('data-onboarding-focus');
  document.querySelectorAll('.onboarding-focus-target,.onboarding-focus-context,.onboarding-tab-target').forEach(node => {
    node.classList.remove('onboarding-focus-target', 'onboarding-focus-context', 'onboarding-tab-target');
    node.removeAttribute('data-onboarding-focus');
  });
}

function onboardingRouteForAction(action) {
  const kind = String(action || '').split(':')[0];
  if (kind === 'map') return 'map';
  if (kind === 'ship') return 'ship';
  return 'planet';
}

const ONBOARDING_VIEW_MODAL_IDS = [
  'onboarding-climate-modal',
  'onboarding-bio-modal',
  'onboarding-harvest-modal',
  'onboarding-claim-modal',
];

function onboardingModalRouteForObjective(objective = S.missionObjective) {
  if (!objective || !isOnboardingObjective(objective)) return null;
  const [kind] = String(objective.action || '').split(':');
  if (kind === 'terraform' || kind === 'bio' || kind === 'wait-harvest' || kind === 'claim') {
    return onboardingRouteForAction(objective.action);
  }
  return null;
}

function onboardingObjectivesMatch(a, b) {
  return !!(
    a && b &&
    a.step === b.step &&
    a.action === b.action
  );
}

function onboardingModalCanOpen(objective = S.missionObjective) {
  const route = onboardingModalRouteForObjective(objective);
  return !route || S.route === route;
}

function closeOnboardingModalElement(modal) {
  if (!modal || !modal.classList.contains('open')) return;
  if (typeof modal._closeOnboardingModal === 'function') {
    modal._closeOnboardingModal();
    return;
  }
  modal.classList.remove('open');
  modal.setAttribute('aria-hidden', 'true');
}

function closeOnboardingViewModalsOutsideRoute(route = S.route) {
  ONBOARDING_VIEW_MODAL_IDS.forEach(id => {
    const modal = el(id);
    if (!modal?.classList.contains('open')) return;
    const modalRoute = modal.dataset.onboardingRoute || 'planet';
    if (modalRoute !== route) closeOnboardingModalElement(modal);
  });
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
    // Navigation tabs stay selectable throughout onboarding; hidden/gated tabs are
    // still disabled by applyOnboardingGate and blocked by the router guard.
    || control?.closest('#tab-bar')
    // Surfaces opened from the top bar stay fully interactive during onboarding.
    // Rankings is gated separately (hidden/disabled) in applyOnboardingGate.
    || control?.closest('#notif-drawer')
    || control?.closest('#planet-hold-modal,#ship-hold-modal,#transfer-modal')
    || control?.closest('#onboarding-climate-modal,#onboarding-bio-modal,#onboarding-harvest-modal,#onboarding-claim-modal,#onboarding-complete-modal')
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
    '#planet-hold-modal.open #planet-hold-close, #ship-hold-modal.open #ship-hold-close, #transfer-modal.open #transfer-cancel, #onboarding-harvest-modal.open #onboarding-harvest-close, #onboarding-climate-modal.open #onboarding-climate-close, #onboarding-bio-modal.open #onboarding-bio-close, #onboarding-claim-modal.open #onboarding-claim-close'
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
  if (target.closest('#tab-bar')) target.classList.add('onboarding-tab-target');
  target.setAttribute('data-onboarding-focus', '1');
  const shell = context || target.closest(
    '.terraform-preview-row,.bio-health-step,.inventory-item-row,.vitals-hold-card,.vitals-step,.map-target-card,.map-target-row,.section,.tab-bar'
  );
  if (shell && shell !== target) shell.classList.add('onboarding-focus-context');
  return true;
}

let _lastOnboardingAutoScrollKey = '';
function onboardingTargetIsComfortablyVisible(target) {
  if (!target) return true;
  const scrollParent = target.closest('.rts-modal-body') || el('main');
  const parentRect = scrollParent?.getBoundingClientRect();
  const rect = target.getBoundingClientRect();
  if (!parentRect || rect.width <= 0 || rect.height <= 0) return true;
  const margin = Math.min(72, Math.max(24, parentRect.height * 0.14));
  return rect.top >= parentRect.top + margin && rect.bottom <= parentRect.bottom - margin;
}

function maybeAutoScrollOnboardingTarget(target, objective, kind, route) {
  if (!target || !objective) return;
  if (target.closest('#tab-bar,#top-bar,#notif-drawer,#map-screen')) return;

  const targetKey = target.id
    || target.dataset.bioAdd
    || target.dataset.terraform
    || target.dataset.itemId
    || target.dataset.route
    || target.textContent?.trim().slice(0, 32)
    || target.tagName;
  const key = `${S.player?.id || ''}:${S.route}:${route}:${objective.step || ''}:${objective.action || ''}:${targetKey}`;
  if (_lastOnboardingAutoScrollKey === key) return;
  if (onboardingTargetIsComfortablyVisible(target)) return;

  _lastOnboardingAutoScrollKey = key;
  const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  requestAnimationFrame(() => {
    target.scrollIntoView({
      behavior: reduceMotion ? 'auto' : 'smooth',
      block: 'center',
      inline: 'nearest',
    });
  });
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
      // Target is a minimum: guide to MAX (one tap fills the hold) rather than stepping
      // +1; once at least the target is queued, point at Confirm.
      if (targetQty && currentQty < targetQty) return row.querySelector('[data-transfer-qty-max]') || row.querySelector('[data-transfer-qty-value]') || row.querySelector('.inventory-inline-transfer-row') || row;
      return row.querySelector('[data-transfer-confirm]') || row;
    }
    if (row.classList.contains('is-expanded')) return row;
    return row;
  }

  if (kind === 'wait-harvest') {
    return el('planet-hold-card') || el('planet-production-val')?.closest('.row') || el('planet-command');
  }

  if (kind === 'claim') return el('claim-btn');

  return null;
}

function onboardingMapTarget() {
  const nodeId = onboardingMapNodeId();
  const selectedNodeId = el('map-panel')?.dataset.selectedNodeId || '';
  const moveBtn = el('map-actions')?.querySelector('[data-map-action="move"]');
  // Highlight the Move button only when the objective's target node is the selected one,
  // so selecting another planet (e.g. the capital) never lights up its Move button.
  if (moveBtn && nodeId && selectedNodeId === String(nodeId)) return moveBtn;
  const planetTarget = el('map-onboarding-target');
  if (planetTarget && !planetTarget.hidden) return planetTarget;
  // No specific target selected: guide via the planet marker only, never an arbitrary
  // Move button, and never the whole map frame.
  return null;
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
    // On the map, guide via the planet marker / Move button only. If neither exists yet,
    // leave the map fully interactive rather than highlighting its frame.
    target = onboardingMapTarget();
    if (!target) return;
  } else if (kind === 'ship') {
    target = el('ship-energy-card') || el('ship-command');
  } else {
    target = onboardingPlanetTarget(kind, arg1, arg2);
  }

  // Punta a un tab della nav bar solo quando il giocatore deve cambiare schermata.
  // Se è già sulla schermata dell'obiettivo, un target in-pagina assente significa che
  // non è ancora renderizzato (o l'obiettivo è in fase di refresh): evidenziare il tab
  // corrente farebbe solo lampeggiare la "freccia d'origine", quindi salta il focus
  // finché il vero target non compare.
  if (!target && S.route !== route) target = onboardingTabTarget(route);
  if (!target) return;

  document.body.classList.add('onboarding-focus-active');
  document.body.dataset.onboardingFocus = kind || 'action';
  markOnboardingFocusTarget(target);
  applyOnboardingControlLocks();
  maybeAutoScrollOnboardingTarget(target, objective, kind, route);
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

// Scripted onboarding: one clear win across four beats — (1) make Homeworld produce
// more, (2) load balls, (3) reach the private colony target, (4) claim it.
// No forge, modules, combat, or further colonies; those come after the finale.
function climateAttributeLabel(attribute) {
  return attribute === 'temperature' ? 'Temperature' : 'Atmosphere';
}

function firstObjectiveClimateAdjustment(p, targetLevel = FIRST_OBJECTIVE_CLIMATE_TARGET_LEVEL) {
  const range = FIRST_OBJECTIVE_CLIMATE_RANGES[targetLevel] || FIRST_OBJECTIVE_CLIMATE_RANGES[1];
  for (const attribute of ['atmosphere', 'temperature']) {
    const value = Number(p?.[attribute] || 0);
    if (value < range.min) {
      return { attribute, direction: 'increase', value, range, targetLevel, label: climateAttributeLabel(attribute) };
    }
    if (value > range.max) {
      return { attribute, direction: 'decrease', value, range, targetLevel, label: climateAttributeLabel(attribute) };
    }
  }
  return null;
}

function firstObjectiveBioBody(step) {
  if ((step?.targetCount || 1) > 1) {
    return `Add another ${step.label}. This raises the food chain toward Stability ${fmtNumber(step.targetCount)}.`;
  }
  const bodies = {
    grass: 'Start the biosphere with Grass. It is the base layer that lets larger life take hold on Homeworld.',
    plant: 'Add Plant next. Plants thicken the biosphere and prepare the planet for trees.',
    tree: 'Add Tree next. Trees complete the plant base that herbivores need.',
    herbivore: 'Add Herbivore once grass, plants, and trees are present. This creates the prey layer that carnivores need.',
    carnivore: "Add Carnivore to complete Homeworld's first full food chain. Stability rises and production doubles.",
  };
  return bodies[step?.type] || 'Build Homeworld through the full biosphere chain. Each layer prepares the next.';
}

function firstObjectiveMissingBioStep(p, targetLevel = FIRST_OBJECTIVE_BIO_TARGET_LEVEL) {
  for (let tier = 1; tier <= targetLevel; tier += 1) {
    for (const step of FIRST_OBJECTIVE_BIO_CHAIN) {
      if ((p?.[step.attr] || 0) < tier) return { ...step, targetCount: tier };
    }
  }
  return null;
}

function firstObjectiveState(p, shipHere, planetItems = [], shipItems = []) {
  if (!p?.is_capital) return null;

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
  const flags = onboardingFlags();
  if (flags.complete) return null;
  const homeDone = flags.home || (Number(p.stability || 0) >= FIRST_OBJECTIVE_BIO_TARGET_LEVEL);
  const cargoDone = flags.cargo || shipBalls >= FIRST_OBJECTIVE_LOAD_TARGET;
  const voyageDone = flags.voyage || arrivedAtVoyageDestination;
  const colonyDone = flags.claim || flags.complete;

  const checks = [
    { label: 'Homeworld biosphere raised', done: homeDone },
    { label: `${FIRST_OBJECTIVE_LOAD_TARGET} balls loaded aboard`, done: cargoDone },
    { label: `Reached ${voyageDestination?.name || 'a nearby world'}`, done: voyageDone },
    { label: 'New colony claimed', done: colonyDone },
  ];

  // Beat 1 — Tune Homeworld's climate, then complete the biosphere to raise output.
  if (!homeDone) {
    if (!shipHere) {
      return {
        step: '1/4',
        title: 'Bring the ship home',
        body: 'Adding life draws on your ship’s energy, so the ship must be in orbit of Homeworld.',
        action: 'map',
        cta: 'Open map',
        checks,
      };
    }
    const climateAdjustment = firstObjectiveClimateAdjustment(p);
    if (climateAdjustment) {
      if (shipEnergy < GAME.TERRAFORM_ENERGY_COST) {
        return {
          step: '1/4',
          title: 'Charge ship energy',
          body: `Terraforming uses ${fmtNumber(GAME.TERRAFORM_ENERGY_COST)} ship energy per adjustment. Current energy: ${fmtNumber(shipEnergy)}. Keep the ship in orbit while the generator charges; once it is ready, the Planet tab will be highlighted again.`,
          action: 'ship',
          cta: 'Open ship',
          checks,
          energyWait: {
            requiredEnergy: GAME.TERRAFORM_ENERGY_COST,
            returnRoute: 'planet',
          },
        };
      }
      return {
        step: '1/4',
        title: `${climateAdjustment.direction === 'increase' ? 'Raise' : 'Adjust'} ${climateAdjustment.label}`,
        body: `Tune Homeworld's climate into the Level ${fmtNumber(climateAdjustment.targetLevel)} band before adding the first biosphere chain. ${climateAdjustment.label} target: ${fmtNumber(climateAdjustment.range.min)}-${fmtNumber(climateAdjustment.range.max)}. Current ${climateAdjustment.label}: ${fmtNumber(climateAdjustment.value)}/${fmtNumber(100)}.`,
        action: `terraform:${climateAdjustment.attribute}:${climateAdjustment.direction}`,
        cta: `${climateAdjustment.direction === 'increase' ? 'Raise' : 'Adjust'} ${climateAdjustment.label}`,
        checks,
        climate: climateAdjustment,
      };
    }
    const missingBio = firstObjectiveMissingBioStep(p);
    if (shipEnergy < GAME.BIO_ENERGY_COST) {
      return {
        step: '1/4',
        title: 'Charge ship energy',
        body: `Adding life uses ${fmtNumber(GAME.BIO_ENERGY_COST)} ship energy. Current energy: ${fmtNumber(shipEnergy)}. Keep the ship in orbit while the generator charges; once it is ready, the Planet tab will be highlighted again.`,
        action: 'ship',
        cta: 'Open ship',
        checks,
        energyWait: {
          requiredEnergy: GAME.BIO_ENERGY_COST,
          returnRoute: 'planet',
        },
      };
    }
    return {
      step: '1/4',
      title: `Add ${missingBio?.label || 'life'} ${fmtNumber(missingBio?.targetCount || 1)}`,
      body: firstObjectiveBioBody(missingBio),
      action: `bio:${missingBio?.type || 'carnivore'}`,
      cta: `Add ${missingBio?.label || 'life'}`,
      checks,
      bio: missingBio,
    };
  }

  // Beat 2 — Load the harvest into the ship.
  if (!cargoDone) {
    const cargoNeed = Math.max(0, FIRST_OBJECTIVE_LOAD_TARGET - shipBalls);
    const productionRate = Number(p.production_rate ?? 0);
    if (!shipHere) {
      return {
        step: '2/4',
        title: 'Bring the ship home',
        body: `${colorLabel} balls are produced on Homeworld. Your ship must be in orbit before it can load cargo.`,
        action: p?.node_id ? `map:${p.node_id}` : 'map',
        cta: 'Open map',
        checks,
      };
    }
    if (cargoNeed > 0 && planetBalls < cargoNeed) {
      const deficit = cargoNeed - planetBalls;
      const etaText = ballEtaToAfford(cargoNeed, planetBalls, productionRate);
      return {
        step: '2/4',
        title: 'Let the harvest build up',
        body: 'Red Balls are coming in. Hold position for a moment, then open the Deposit and load enough to claim the colony.',
        action: 'wait-harvest',
        cta: etaText ? `Ready in ${etaText}` : 'Hold position',
        checks,
        harvest: {
          color,
          colorLabel,
          planetBalls,
          shipBalls,
          cargoNeed,
          deficit,
          etaText,
          productionRate,
        },
      };
    }
    return {
      step: '2/4',
      title: `Load ${fmtNumber(cargoNeed || FIRST_OBJECTIVE_LOAD_TARGET)} ${colorLabel} Balls`,
      body: planetBalls > 0
        ? `Move ${colorLabel.toLowerCase()} balls from Homeworld into the ship hold — the harvest to carry on your first voyage.`
        : `Homeworld is producing now. Wait for the next tick, then load ${colorLabel.toLowerCase()} balls from Planet Inventory.`,
      action: `load-balls:${ballItemId(planetItems, color) || ''}:${color}`,
      cta: planetBalls > 0 ? 'Load balls' : 'Check inventory',
      checks,
    };
  }

  // Beat 3 — Travel to the server-created colony target.
  if (!voyageDone) {
    return {
      step: '3/4',
      title: `Reach ${voyageDestination?.name || 'a nearby world'}`,
      body: voyageDestination?.name
        ? `Open the Space Map, select ${voyageDestination.name}, tap Move Here, then wait for arrival.`
        : 'Open the Space Map, select the colony target, tap Move Here, then wait for arrival.',
      action: voyageNodeId ? `map:${voyageNodeId}` : 'map',
      cta: 'Open map',
      checks,
    };
  }

  if (!arrivedAtVoyageDestination) {
    return {
      step: '4/4',
      title: `Return to ${voyageDestination?.name || 'the colony'}`,
      body: 'The first voyage is complete. Return to the colony target so the ship can claim it.',
      action: voyageNodeId ? `map:${voyageNodeId}` : 'map',
      cta: 'Open map',
      checks,
    };
  }

  // Beat 4 — Claim the colony for the player; completes when the backend marks it complete.
  return {
    step: '4/4',
    title: 'Claim the planet',
    body: 'You’ve arrived. Name your new colony and claim it to make this world yours.',
    action: 'claim',
    cta: 'Claim',
    checks,
  };
}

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

async function afterLogin({ showCapital = false } = {}) {
  _installBackHandler();
  await refreshCurrentPlayer().catch(e => console.warn('refreshCurrentPlayer:', e));
  updateAccountMenu();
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
    updateTopbarShipStats();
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

  try {
    const data = await api('GET', '/planets/');
    S.planets = data.planets || [];
    const planet = S.planets.find(atNode);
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

function renderInventoryInlineActions({ hasTransferAction, canTransfer, transferDisabledReason, canEquip, canUse, canDestroy, source }) {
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
  if (canDestroy) {
    buttons.push(`<button type="button" class="btn btn-danger btn-sm inventory-inline-action-btn" data-inventory-action="destroy">${rtsIcon('trash')} Destroy</button>`);
  }
  return buttons.join('');
}

function renderInventoryInlineDestroy({ max }) {
  const defaultQty = Math.max(1, Math.min(5, Number(max || 1)));
  return `
    <div class="inventory-inline-destroy" aria-label="Destroy quantity">
      <div class="inventory-inline-transfer-row">
        <span class="inventory-inline-transfer-label">Quantity:</span>
        <input type="text" inputmode="numeric" class="inventory-inline-transfer-value" data-destroy-qty-value value="${defaultQty}" aria-label="Destroy quantity">
        <button type="button" class="btn btn-ghost btn-sm inventory-qty-max" data-destroy-qty-max>MAX</button>
      </div>
      <div class="inventory-inline-transfer-actions">
        <button type="button" class="btn btn-danger btn-sm inventory-transfer-confirm" data-destroy-confirm>${rtsIcon('trash')} <span data-destroy-confirm-label>Destroy ${defaultQty}</span></button>
        <button type="button" class="btn btn-ghost btn-sm inventory-transfer-cancel" data-destroy-cancel>Cancel</button>
      </div>
    </div>`;
}

function renderInventoryInlineTransfer({ source, max, targetQty = 0 }) {
  const isLoad = source === 'planet';
  const directionLabel = isLoad ? 'Load' : 'Unload';
  const desiredQty = Math.max(0, Number(targetQty || 0));
  const defaultQty = Math.max(1, Math.min(5, Number(max || 1)));
  const initialQty = desiredQty ? 1 : defaultQty;
  const qtyLabel = 'Quantity:';
  return `
    <div class="inventory-inline-transfer" aria-label="${directionLabel} quantity">
      <div class="inventory-inline-transfer-row">
        <span class="inventory-inline-transfer-label">${qtyLabel}</span>
        <input type="text" inputmode="numeric" class="inventory-inline-transfer-value" data-transfer-qty-value value="${initialQty}" aria-label="${directionLabel} quantity">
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

function sumInventoryQty(items = [], itemId = null) {
  return (items || [])
    .filter(item => itemId == null || Number(item.item_id) === Number(itemId))
    .reduce((sum, item) => sum + Number(item.quantity || 0), 0);
}

async function refreshInventoryTransferMax(row) {
  if (!row) return 0;
  const itemId = parseInt(row.dataset.itemId, 10);
  const source = row.dataset.itemSource;
  const planetId = parseInt(row.dataset.planetId, 10);
  let sourceQty = 0;
  let destinationSpace = null;

  if (source === 'planet') {
    if (!planetId || !S.ship?.id) return 0;
    const [planetItems, shipItems] = await Promise.all([
      getPlanetInventory(planetId),
      getShipInventory(S.ship.id),
    ]);
    S.planetInventoryItems = planetItems;
    S.planetInventorySummary = { total: sumInventoryQty(planetItems) };
    S.shipHoldUsed = sumInventoryQty(shipItems);
    S.shipHoldTransferReady = true;
    sourceQty = sumInventoryQty(planetItems, itemId);
    destinationSpace = Math.max(0, Number(S.ship?.hold ?? 0) - Number(S.shipHoldUsed ?? 0));
  } else if (source === 'ship') {
    if (!planetId || !S.ship?.id) return 0;
    const [shipItems, planetItems] = await Promise.all([
      getShipInventory(S.ship.id),
      getPlanetInventory(planetId),
    ]);
    S.shipHoldUsed = sumInventoryQty(shipItems);
    S.planetInventoryItems = planetItems;
    S.planetInventorySummary = { total: sumInventoryQty(planetItems) };
    S.planetInventoryTransferReady = true;
    sourceQty = sumInventoryQty(shipItems, itemId);
    destinationSpace = inventoryDestinationSpace(source);
  } else {
    return parseInt(row.dataset.max, 10) || 0;
  }

  const nextMax = Math.floor(Math.max(0, Math.min(sourceQty, destinationSpace ?? sourceQty)));
  row.dataset.max = String(nextMax);
  row.dataset.stackQty = String(sourceQty);
  row.dataset.canTransfer = nextMax > 0 ? '1' : '0';
  const qtyEl = row.querySelector('.item-qty');
  if (qtyEl) qtyEl.textContent = fmtNumber(sourceQty);
  setInventoryInlineTransferQty(row, Math.min(getInventoryInlineTransferQty(row), nextMax || 1));
  return nextMax;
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
    const canDestroy = source === 'ship' && (item.quantity || 0) > 0;
    const hasActions = hasTransferAction || canEquip || canUse || canDestroy;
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
        data-can-use="${canUse ? '1' : '0'}"
        data-can-destroy="${canDestroy ? '1' : '0'}"
        data-destroy-max="${item.quantity || 0}"` : '';
    const ballColorAttr = hasBallIcon ? ` data-ball-color="${esc(hasBallIcon)}"` : '';
    return `
      <div class="item-row inventory-item-row${hasActions ? ' item-row-actionable' : ''}"${rowAttrs}${ballColorAttr}>
        <div class="inventory-item-main">
          <span class="item-name ${hasBallIcon ? 'item-name-ball' : ''}">${renderInventoryItemName(item.name)}</span>
          ${item.ship_slot === 'battery' ? `<span class="item-charge chip" title="Stored charge">${rtsIcon('battery')} ${fmtNumber(Math.round(item.stored_energy || 0))}</span>` : ''}
          <span class="item-qty">${fmtNumber(item.quantity)}</span>
          ${hasActions ? '<span class="inventory-item-expand-indicator" aria-hidden="true">▾</span>' : ''}
        </div>
        ${hasActions ? `<div class="inventory-inline-actions" aria-label="Item actions">${renderInventoryInlineActions({ hasTransferAction, canTransfer, transferDisabledReason, canEquip, canUse, canDestroy, source })}</div>` : ''}
        ${canTransfer ? renderInventoryInlineTransfer({ source, max: transferMax, targetQty: transferTargetQty }) : ''}
        ${canDestroy ? renderInventoryInlineDestroy({ max: item.quantity }) : ''}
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
  if (!expanded) row.classList.remove('is-transfer-open', 'is-transfer-busy', 'is-destroy-open', 'is-destroy-busy');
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
  const maxQty = parseInt(row?.dataset.max, 10) || 0;
  if (maxQty <= 0) return 0;
  const rawQty = parseInt(valueEl?.value || '1', 10) || 1;
  return Math.max(1, Math.min(maxQty, rawQty));
}

function setInventoryInlineTransferQty(row, qty) {
  const valueEl = row?.querySelector('[data-transfer-qty-value]');
  if (!valueEl) return;
  const maxQty = parseInt(row.dataset.max, 10) || 0;
  const nextQty = maxQty > 0 ? Math.max(1, Math.min(maxQty, qty || 1)) : 0;
  valueEl.value = String(nextQty);
  if (isOnboardingLoadBallsRow(row)) scheduleMissionObjectiveRender();
}

function openInventoryInlineTransfer(row) {
  if (!row || row.dataset.canTransfer !== '1') return;
  const maxQty = parseInt(row.dataset.max, 10) || 1;
  row.classList.add('is-expanded', 'is-transfer-open');
  row.classList.remove('is-destroy-open', 'is-destroy-busy');
  row.setAttribute('aria-expanded', 'true');
  setInventoryInlineTransferQty(row, onboardingLoadRowTargetQty(row) ? 1 : Math.max(1, Math.min(5, maxQty)));
  scheduleMissionObjectiveRender();
}

async function confirmInventoryInlineTransfer(row) {
  if (!row || row.dataset.canTransfer !== '1' || row.classList.contains('is-transfer-busy')) return;
  const itemId = parseInt(row.dataset.itemId, 10);
  const planetId = parseInt(row.dataset.planetId, 10);
  const direction = row.dataset.transferDirection;
  const path = direction === 'load'
    ? `/planets/${planetId}/load-item`
    : `/planets/${planetId}/unload-item`;

  row.classList.add('is-transfer-busy');
  try {
    const freshMax = await refreshInventoryTransferMax(row);
    if (freshMax <= 0) {
      row.classList.remove('is-transfer-open', 'is-transfer-busy');
      showTopAlert('err', 'Nothing available to transfer.');
      if (S.onTransferComplete) await S.onTransferComplete();
      return;
    }
    const qty = getInventoryInlineTransferQty(row);
    await api('POST', path, { ship_id: S.ship.id, item_id: itemId, quantity: qty });
    row.classList.remove('is-transfer-open', 'is-transfer-busy');
    if (S.onTransferComplete) await S.onTransferComplete();
  } catch (e) {
    row.classList.remove('is-transfer-busy');
    showTopAlert('err', errorMessage(e));
  }
}

function getInventoryInlineDestroyQty(row) {
  const valueEl = row?.querySelector('[data-destroy-qty-value]');
  const maxQty = parseInt(row?.dataset.destroyMax, 10) || 0;
  if (maxQty <= 0) return 0;
  const rawQty = parseInt(valueEl?.value || '1', 10) || 1;
  return Math.max(1, Math.min(maxQty, rawQty));
}

function setInventoryInlineDestroyQty(row, qty) {
  const valueEl = row?.querySelector('[data-destroy-qty-value]');
  if (!valueEl) return;
  const maxQty = parseInt(row.dataset.destroyMax, 10) || 0;
  const nextQty = maxQty > 0 ? Math.max(1, Math.min(maxQty, qty || 1)) : 0;
  valueEl.value = String(nextQty);
  const labelEl = row.querySelector('[data-destroy-confirm-label]');
  if (labelEl) labelEl.textContent = `Destroy ${nextQty}`;
}

function openInventoryInlineDestroy(row) {
  if (!row || row.dataset.canDestroy !== '1') return;
  const maxQty = parseInt(row.dataset.destroyMax, 10) || 1;
  row.classList.add('is-expanded', 'is-destroy-open');
  row.classList.remove('is-transfer-open');
  row.setAttribute('aria-expanded', 'true');
  setInventoryInlineDestroyQty(row, Math.max(1, Math.min(5, maxQty)));
}

async function confirmInventoryInlineDestroy(row, handlers = {}) {
  if (!row || row.dataset.canDestroy !== '1' || row.classList.contains('is-destroy-busy')) return;
  if (!handlers.destroy) return;
  const instanceId = parseInt(row.dataset.instanceId, 10);
  const qty = getInventoryInlineDestroyQty(row);
  if (!instanceId || qty <= 0) return;
  row.classList.add('is-destroy-busy');
  try {
    await handlers.destroy(instanceId, qty);
  } finally {
    row.classList.remove('is-destroy-open', 'is-destroy-busy');
  }
}

function runInventoryItemAction(row, action, handlers = {}) {
  if (!row || !action) return;
  const itemId = parseInt(row.dataset.itemId, 10);

  if (action === 'transfer' && row.dataset.canTransfer === '1') {
    openInventoryInlineTransfer(row);
    return;
  }

  if (action === 'destroy' && row.dataset.canDestroy === '1') {
    openInventoryInlineDestroy(row);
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
    const qtyInput = row.querySelector('[data-transfer-qty-value]');
    if (qtyInput) {
      qtyInput.onclick = e => e.stopPropagation();
      // Allow free typing: strip non-digits but defer clamping until blur/Enter so
      // partial input (and a temporarily empty field) isn't snapped back mid-edit.
      qtyInput.oninput = () => {
        const digits = qtyInput.value.replace(/\D+/g, '');
        if (digits !== qtyInput.value) qtyInput.value = digits;
        if (isOnboardingLoadBallsRow(row)) scheduleMissionObjectiveRender();
      };
      qtyInput.onchange = () => setInventoryInlineTransferQty(row, getInventoryInlineTransferQty(row));
      qtyInput.onblur = () => setInventoryInlineTransferQty(row, getInventoryInlineTransferQty(row));
      qtyInput.onkeydown = e => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        e.stopPropagation();
        setInventoryInlineTransferQty(row, getInventoryInlineTransferQty(row));
        confirmInventoryInlineTransfer(row);
      };
    }
    const maxBtn = row.querySelector('[data-transfer-qty-max]');
    if (maxBtn) {
      maxBtn.onclick = async e => {
        e.preventDefault();
        e.stopPropagation();
        maxBtn.disabled = true;
        try {
          const maxQty = await refreshInventoryTransferMax(row);
          setInventoryInlineTransferQty(row, maxQty);
        } catch (err) {
          showTopAlert('err', errorMessage(err, 'Unable to refresh max quantity.'));
        } finally {
          maxBtn.disabled = false;
        }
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
    const destroyQtyInput = row.querySelector('[data-destroy-qty-value]');
    if (destroyQtyInput) {
      destroyQtyInput.onclick = e => e.stopPropagation();
      // Same free-typing behavior as the transfer quantity: strip non-digits while typing,
      // clamp only on blur/change/Enter so a partially typed value isn't snapped mid-edit.
      destroyQtyInput.oninput = () => {
        const digits = destroyQtyInput.value.replace(/\D+/g, '');
        if (digits !== destroyQtyInput.value) destroyQtyInput.value = digits;
      };
      destroyQtyInput.onchange = () => setInventoryInlineDestroyQty(row, getInventoryInlineDestroyQty(row));
      destroyQtyInput.onblur = () => setInventoryInlineDestroyQty(row, getInventoryInlineDestroyQty(row));
      destroyQtyInput.onkeydown = e => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        e.stopPropagation();
        setInventoryInlineDestroyQty(row, getInventoryInlineDestroyQty(row));
        confirmInventoryInlineDestroy(row, handlers);
      };
    }
    const destroyMaxBtn = row.querySelector('[data-destroy-qty-max]');
    if (destroyMaxBtn) {
      destroyMaxBtn.onclick = e => {
        e.preventDefault();
        e.stopPropagation();
        setInventoryInlineDestroyQty(row, parseInt(row.dataset.destroyMax, 10) || 1);
      };
    }
    const destroyConfirmBtn = row.querySelector('[data-destroy-confirm]');
    if (destroyConfirmBtn) {
      destroyConfirmBtn.onclick = e => {
        e.preventDefault();
        e.stopPropagation();
        confirmInventoryInlineDestroy(row, handlers);
      };
    }
    const destroyCancelBtn = row.querySelector('[data-destroy-cancel]');
    if (destroyCancelBtn) {
      destroyCancelBtn.onclick = e => {
        e.preventDefault();
        e.stopPropagation();
        row.classList.remove('is-destroy-open', 'is-destroy-busy');
      };
    }
  });
}



function shipCombatPreviewStats(ship) {
  if (!ship) return { powered: false, attack: 0, defense: 0, hp: 0, hull: 0 };
  // Server-computed (game/economy.py) effective stats, so the preview matches the
  // numbers combat resolves with, including forge output modifiers and power gating.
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
  const atkDef = level + GARRISON_ATK_DEF_BONUS;
  return { powered: true, attack: atkDef, defense: atkDef, hp, hull: hp, level, stability };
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

// Mirror of game/combat.py scaled_damage and constants, kept in sync with the backend.
const COMBAT_SCALE = 100;
const COMBAT_DEFENSE_WEIGHT = 2;
const COMBAT_DAMAGE_SPREAD = 0.5; // matches random.uniform(0.5, 1.5)

// Seeded PRNG (xmur3 hash -> mulberry32) so the win-chance preview is a pure
// function of the matchup: the same fight always shows the same percentage, and
// the number only moves when the underlying stats actually change. Re-rolling
// Math.random() on every render made an unchanged fight flicker by several points
// per open, which read as the preview being "random".
function xmur3(str) {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return h >>> 0;
  };
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function combatScaledDamage(attack, defense, rng) {
  if (attack <= 0) return 1;
  const mitigation = attack / (attack + COMBAT_DEFENSE_WEIGHT * defense);
  const roll = 1 - COMBAT_DAMAGE_SPREAD + rng() * 2 * COMBAT_DAMAGE_SPREAD;
  return Math.max(1, Math.round(attack * COMBAT_SCALE * mitigation * roll));
}

// Monte Carlo estimate of the win chance, replaying the real combat loop. When
// defenderTiesWin is true (planet garrison), a round that destroys both sides
// counts as a defender win (home turf advantage).
function attackSuccessPreview(attacker, target, stance, { defenderTiesWin = false } = {}) {
  const mods = stanceCombatPreviewModifiers(stance);
  const attackerHp = Math.max(0, Number(attacker.hp || 0));
  const targetHp = Math.max(0, Number(target.hp || 0));
  const sAtk = Math.max(0, Math.round(Number(attacker.attack || 0) * mods.damage));
  const sDef = Math.max(0, Math.round(Number(attacker.defense || 0) * mods.defense));
  const tAtk = Math.max(0, Number(target.attack || 0));
  const tDef = Math.max(0, Number(target.defense || 0));

  if (!attackerHp || !targetHp) {
    return { label: 'UNKNOWN', tone: 'unknown', detail: 'Missing hull data' };
  }

  // Seed the Monte Carlo from the matchup itself so reopening the same fight shows
  // the same estimate; 2000 trials keep the sampling error to ~1 point.
  const seedKey = `${attackerHp}|${sAtk}|${sDef}|${targetHp}|${tAtk}|${tDef}|${mods.dodge}|${defenderTiesWin ? 1 : 0}`;
  const rng = mulberry32(xmur3(seedKey)());

  const TRIALS = 2000;
  let wins = 0;
  let totalRounds = 0;
  for (let i = 0; i < TRIALS; i++) {
    let sh = attackerHp;
    let gh = targetHp;
    let rounds = 0;
    while (sh > 1 && gh > 1 && rounds < 500) {
      rounds++;
      const dodges = rng() < mods.dodge;
      gh -= combatScaledDamage(sAtk, tDef, rng);
      sh -= dodges ? 0 : combatScaledDamage(tAtk, sDef, rng);
    }
    if (gh <= 1 && (!defenderTiesWin || sh > 1)) wins++;
    totalRounds += rounds;
  }

  const pct = clampCombatChance((100 * wins) / TRIALS);
  const avgRounds = Math.max(1, Math.round(totalRounds / TRIALS));
  const tone = pct >= 70 ? 'good' : pct >= 45 ? 'even' : 'bad';
  return {
    label: `~${pct}%`,
    tone,
    detail: `Est. ${avgRounds} round${avgRounds === 1 ? '' : 's'}`,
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
  defenderTiesWin = false,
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
  const stance = S.ship?.stance || DEFAULT_STANCE;
  const stanceLabel = STANCE_LABELS[stance] || STANCE_LABELS[DEFAULT_STANCE];
  const attackerHp = attacker.hull > 0 ? `${fmtNumber(attacker.hp)}/${fmtNumber(attacker.hull)}` : (attacker.hp || '?');
  const targetHp = targetStats?.hull > 0 ? `${fmtNumber(targetStats.hp)}/${fmtNumber(targetStats.hull)}` : (targetStats?.hp || '?');
  const resolvedSuccess = success || attackSuccessPreview(attacker, targetStats || {}, stance, { defenderTiesWin });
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
    confirmBtn.onclick = null;
    cancelBtn.onclick = null;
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
    closeBtn.onclick = null;
    modal.onclick = null;
  };

  closeBtn.onclick = close;
  modal.onclick = e => {
    if (e.target === modal) close();
  };
  modal.classList.add('open');
}

function ensureOnboardingClimateModal() {
  let modal = el('onboarding-climate-modal');
  if (modal) return modal;

  modal = document.createElement('div');
  modal.id = 'onboarding-climate-modal';
  modal.className = 'rts-modal attack-preview-modal';
  modal.setAttribute('aria-hidden', 'true');
  modal.innerHTML = `
    <div class="rts-modal-box" role="dialog" aria-modal="true" aria-labelledby="onboarding-climate-title">
      <div class="rts-modal-header">
        <div id="onboarding-climate-title" class="rts-modal-title">
          <span class="rts-modal-title-text">TUNE THE CLIMATE</span>
        </div>
        <button class="btn btn-ghost btn-icon rts-modal-close onboarding-climate-close-control" id="onboarding-climate-close" type="button" aria-label="Close">${rtsIcon('close')}</button>
      </div>
      <div class="rts-modal-body">
        <div class="attack-preview-panel" id="onboarding-climate-body"></div>
      </div>
    </div>
  `;
  document.body.appendChild(modal);
  return modal;
}

function openOnboardingClimateModal(climate = {}) {
  const modal = ensureOnboardingClimateModal();
  const body = el('onboarding-climate-body');
  const titleEl = el('onboarding-climate-title')?.querySelector('.rts-modal-title-text');
  const closeBtn = el('onboarding-climate-close');
  if (!modal || !body || !closeBtn) return;
  modal.dataset.onboardingRoute = 'planet';

  const label = climate.label || climateAttributeLabel(climate.attribute);
  const directionLabel = climate.direction === 'decrease' ? 'Lower' : 'Raise';
  const targetLevel = Number(climate.targetLevel || 1);
  const range = climate.range || FIRST_OBJECTIVE_CLIMATE_RANGES[targetLevel] || FIRST_OBJECTIVE_CLIMATE_RANGES[1];
  const value = Number(climate.value ?? S.missionTargetPlanet?.[climate.attribute] ?? 0);
  if (titleEl) titleEl.textContent = `TUNE ${String(label || 'CLIMATE').toUpperCase()}`;

  const reason = targetLevel > 1
    ? 'A stronger climate band raises the planet level, opening room for the next biosphere tier.'
    : 'Life needs a stable climate band before the first biosphere layer can survive.';
  body.innerHTML = `
    <p class="mission-copy">Atmosphere and Temperature set the planet level. ${esc(reason)}</p>
    <div class="attack-preview-stat"><span>Control</span><strong>${esc(label)}</strong></div>
    <div class="attack-preview-stat"><span>Current</span><strong>${fmtNumber(value)} / ${fmtNumber(100)}</strong></div>
    <div class="attack-preview-stat"><span>Target band</span><strong>Level ${fmtNumber(targetLevel)}: ${fmtNumber(range.min)}-${fmtNumber(range.max)}</strong></div>
    <div class="attack-preview-stat"><span>Next action</span><strong>${esc(directionLabel)} ${esc(label)}</strong></div>
    <button class="btn btn-primary btn-full" id="onboarding-climate-confirm" type="button">Show control</button>
  `;

  const closeBtns = [
    closeBtn,
    el('onboarding-climate-confirm'),
  ].filter(Boolean);
  const close = () => {
    modal.classList.remove('open');
    modal.setAttribute('aria-hidden', 'true');
    closeBtns.forEach(btn => { btn.onclick = null; });
    modal.onclick = null;
    delete modal.dataset.onboardingRoute;
    modal._closeOnboardingModal = null;
  };

  closeBtns.forEach(btn => { btn.onclick = close; });
  modal._closeOnboardingModal = close;
  // Backdrop clicks intentionally do NOT close onboarding modals: the scripted
  // tutorial drives them, so an accidental outside-click dismissal would confuse
  // the player. They close only via the X control.
  modal.setAttribute('aria-hidden', 'false');
  modal.classList.add('open');
}

function maybeShowOnboardingClimateModal(objective = S.missionObjective) {
  if (!S.player || !objective || !isOnboardingObjective(objective)) return;
  const [kind, attribute] = String(objective.action || '').split(':');
  if (kind !== 'terraform' || !attribute) return;
  if (!onboardingModalCanOpen(objective)) return;
  const climate = objective.climate || {};
  const key = `onboardingClimateModal:${S.player.id}`;
  if (localStorage.getItem(key)) return;
  safeSetItem(key, '1');
  openOnboardingClimateModal({
    ...climate,
    attribute,
    label: climate.label || climateAttributeLabel(attribute),
  });
}

function ensureOnboardingBioModal() {
  let modal = el('onboarding-bio-modal');
  if (modal) return modal;

  modal = document.createElement('div');
  modal.id = 'onboarding-bio-modal';
  modal.className = 'rts-modal attack-preview-modal';
  modal.setAttribute('aria-hidden', 'true');
  modal.innerHTML = `
    <div class="rts-modal-box" role="dialog" aria-modal="true" aria-labelledby="onboarding-bio-title">
      <div class="rts-modal-header">
        <div id="onboarding-bio-title" class="rts-modal-title">
          <span class="rts-modal-title-text">BUILD THE BIOSPHERE</span>
        </div>
        <button class="btn btn-ghost btn-icon rts-modal-close onboarding-bio-close-control" id="onboarding-bio-close" type="button" aria-label="Close">${rtsIcon('close')}</button>
      </div>
      <div class="rts-modal-body">
        <div class="attack-preview-panel" id="onboarding-bio-body"></div>
      </div>
    </div>
  `;
  document.body.appendChild(modal);
  return modal;
}

function openOnboardingBioModal(bio = {}) {
  const modal = ensureOnboardingBioModal();
  const body = el('onboarding-bio-body');
  const closeBtn = el('onboarding-bio-close');
  if (!modal || !body || !closeBtn) return;
  modal.dataset.onboardingRoute = 'planet';

  const nextType = bio.type || String(S.missionObjective?.action || '').split(':')[1] || 'grass';
  const nextStep = FIRST_OBJECTIVE_BIO_CHAIN.find(step => step.type === nextType) || FIRST_OBJECTIVE_BIO_CHAIN[0];
  const nextTier = Number(bio.targetCount || 1);
  const chainText = FIRST_OBJECTIVE_BIO_CHAIN.map(step => step.label).join(' > ');
  body.innerHTML = `
    <p class="mission-copy">Homeworld grows in layers. Add each life form in order to complete the first food chain. The full chain raises Stability, and Stability increases Red Ball production.</p>
    <div class="attack-preview-stat"><span>Chain</span><strong>${esc(chainText)}</strong></div>
    <div class="attack-preview-stat"><span>Next</span><strong>Add ${esc(nextStep.label)} ${fmtNumber(nextTier)}</strong></div>
    <div class="attack-preview-stat"><span>Payoff</span><strong>Stability up, production up</strong></div>
    <button class="btn btn-primary btn-full" id="onboarding-bio-confirm" type="button">Show biology</button>
  `;

  const closeBtns = [
    closeBtn,
    el('onboarding-bio-confirm'),
  ].filter(Boolean);
  const close = () => {
    modal.classList.remove('open');
    modal.setAttribute('aria-hidden', 'true');
    closeBtns.forEach(btn => { btn.onclick = null; });
    modal.onclick = null;
    delete modal.dataset.onboardingRoute;
    modal._closeOnboardingModal = null;
  };

  closeBtns.forEach(btn => { btn.onclick = close; });
  modal._closeOnboardingModal = close;
  // Backdrop clicks intentionally do NOT close onboarding modals: the scripted
  // tutorial drives them, so an accidental outside-click dismissal would confuse
  // the player. They close only via the X control.
  modal.setAttribute('aria-hidden', 'false');
  modal.classList.add('open');
}

function maybeShowOnboardingBioModal(objective = S.missionObjective) {
  if (!S.player || !objective || !isOnboardingObjective(objective)) return;
  const [kind] = String(objective.action || '').split(':');
  if (kind !== 'bio') return;
  if (!onboardingModalCanOpen(objective)) return;
  const key = `onboardingBioModal:${S.player.id}`;
  if (localStorage.getItem(key)) return;
  safeSetItem(key, '1');
  openOnboardingBioModal(objective.bio || {});
}

function ensureOnboardingHarvestModal() {
  let modal = el('onboarding-harvest-modal');
  if (modal) return modal;

  modal = document.createElement('div');
  modal.id = 'onboarding-harvest-modal';
  modal.className = 'rts-modal attack-preview-modal';
  modal.setAttribute('aria-hidden', 'true');
  modal.innerHTML = `
    <div class="rts-modal-box" role="dialog" aria-modal="true" aria-labelledby="onboarding-harvest-title">
      <div class="rts-modal-header">
        <div id="onboarding-harvest-title" class="rts-modal-title">
          <span class="rts-modal-title-text">LET THE HARVEST BUILD UP</span>
        </div>
        <button class="btn btn-ghost btn-icon rts-modal-close onboarding-harvest-close-control" id="onboarding-harvest-close" type="button" aria-label="Close">${rtsIcon('close')}</button>
      </div>
      <div class="rts-modal-body">
        <div class="attack-preview-panel" id="onboarding-harvest-body"></div>
      </div>
    </div>
  `;
  document.body.appendChild(modal);
  return modal;
}

function openOnboardingHarvestModal(harvest = {}) {
  const modal = ensureOnboardingHarvestModal();
  const body = el('onboarding-harvest-body');
  const closeBtn = el('onboarding-harvest-close');
  if (!modal || !body || !closeBtn) return;
  modal.dataset.onboardingRoute = 'planet';

  const colorLabel = harvest.colorLabel || 'Red';
  const planetBalls = Number(harvest.planetBalls || 0);
  const shipBalls = Number(harvest.shipBalls || 0);
  const cargoNeed = Number(harvest.cargoNeed || FIRST_OBJECTIVE_LOAD_TARGET);
  const deficit = Number(harvest.deficit || Math.max(0, cargoNeed - planetBalls));
  const etaText = harvest.etaText || 'soon';
  body.innerHTML = `
    <p class="mission-copy">Red Balls are coming in. Hold position for a moment, then open the Deposit and load enough to claim the colony.</p>
    <div class="attack-preview-stat"><span>Deposit</span><strong>${fmtNumber(planetBalls)} / ${fmtNumber(cargoNeed)} ${esc(colorLabel)} Balls</strong></div>
    ${shipBalls > 0 ? `<div class="attack-preview-stat"><span>Aboard</span><strong>${fmtNumber(shipBalls)} / ${fmtNumber(FIRST_OBJECTIVE_LOAD_TARGET)}</strong></div>` : ''}
    <div class="attack-preview-stat"><span>Need</span><strong>${fmtNumber(deficit)} more</strong></div>
    <div class="attack-preview-stat"><span>ETA</span><strong>${esc(etaText)}</strong></div>
    <button class="btn btn-primary btn-full" id="onboarding-harvest-confirm" type="button">Hold position</button>
  `;

  const closeBtns = [
    closeBtn,
    el('onboarding-harvest-confirm'),
  ].filter(Boolean);
  const close = () => {
    modal.classList.remove('open');
    modal.setAttribute('aria-hidden', 'true');
    closeBtns.forEach(btn => { btn.onclick = null; });
    modal.onclick = null;
    delete modal.dataset.onboardingRoute;
    modal._closeOnboardingModal = null;
  };

  closeBtns.forEach(btn => { btn.onclick = close; });
  modal._closeOnboardingModal = close;
  // Backdrop clicks intentionally do NOT close onboarding modals: the scripted
  // tutorial drives them, so an accidental outside-click dismissal would confuse
  // the player. They close only via the X control.
  modal.setAttribute('aria-hidden', 'false');
  modal.classList.add('open');
}

function maybeShowOnboardingHarvestModal(objective = S.missionObjective) {
  if (!S.player || !objective || !isOnboardingObjective(objective)) return;
  const [kind] = String(objective.action || '').split(':');
  if (kind !== 'wait-harvest') return;
  if (!onboardingModalCanOpen(objective)) return;
  const key = `onboardingHarvestModal:${S.player.id}`;
  if (localStorage.getItem(key)) return;
  safeSetItem(key, '1');
  openOnboardingHarvestModal(objective.harvest || {});
}

function ensureOnboardingClaimModal() {
  let modal = el('onboarding-claim-modal');
  if (modal) return modal;

  modal = document.createElement('div');
  modal.id = 'onboarding-claim-modal';
  modal.className = 'rts-modal attack-preview-modal';
  modal.setAttribute('aria-hidden', 'true');
  modal.innerHTML = `
    <div class="rts-modal-box" role="dialog" aria-modal="true" aria-labelledby="onboarding-claim-title">
      <div class="rts-modal-header">
        <div id="onboarding-claim-title" class="rts-modal-title">
          <span class="rts-modal-title-text">CLAIM THE COLONY</span>
        </div>
        <button class="btn btn-ghost btn-icon rts-modal-close onboarding-claim-close-control" id="onboarding-claim-close" type="button" aria-label="Close">${rtsIcon('close')}</button>
      </div>
      <div class="rts-modal-body">
        <div class="attack-preview-panel" id="onboarding-claim-body"></div>
      </div>
    </div>
  `;
  document.body.appendChild(modal);
  return modal;
}

function openOnboardingClaimModal() {
  const modal = ensureOnboardingClaimModal();
  const body = el('onboarding-claim-body');
  const closeBtn = el('onboarding-claim-close');
  if (!modal || !body || !closeBtn) return;
  modal.dataset.onboardingRoute = 'planet';

  const planetName = S.currentPlanet && !S.currentPlanet.owner_id
    ? S.currentPlanet.name
    : 'this planet';
  const claimCost = GAME.CLAIM_RED_BALL_COST || FIRST_OBJECTIVE_LOAD_TARGET;
  body.innerHTML = `
    <p class="mission-copy">You are in orbit of the colony target. Name it, then claim the planet to make your first outpost official.</p>
    <div class="attack-preview-stat"><span>Target</span><strong>${esc(planetName)}</strong></div>
    <div class="attack-preview-stat"><span>Cost</span><strong>${fmtNumber(claimCost)} Red Balls from cargo</strong></div>
    <div class="attack-preview-stat"><span>Result</span><strong>The planet joins your faction</strong></div>
    <button class="btn btn-primary btn-full" id="onboarding-claim-confirm" type="button">Show claim</button>
  `;

  const closeBtns = [
    closeBtn,
    el('onboarding-claim-confirm'),
  ].filter(Boolean);
  const close = () => {
    modal.classList.remove('open');
    modal.setAttribute('aria-hidden', 'true');
    closeBtns.forEach(btn => { btn.onclick = null; });
    modal.onclick = null;
    delete modal.dataset.onboardingRoute;
    modal._closeOnboardingModal = null;
  };

  closeBtns.forEach(btn => { btn.onclick = close; });
  modal._closeOnboardingModal = close;
  // Backdrop clicks intentionally do NOT close onboarding modals: the scripted
  // tutorial drives them, so an accidental outside-click dismissal would confuse
  // the player. They close only via the X control.
  modal.setAttribute('aria-hidden', 'false');
  modal.classList.add('open');
}

function maybeShowOnboardingClaimModal(objective = S.missionObjective) {
  if (!S.player || !objective || !isOnboardingObjective(objective)) return;
  const [kind] = String(objective.action || '').split(':');
  if (kind !== 'claim') return;
  if (!onboardingModalCanOpen(objective)) return;
  const key = `onboardingClaimModal:${S.player.id}`;
  if (localStorage.getItem(key)) return;
  safeSetItem(key, '1');
  openOnboardingClaimModal();
}

function showQueuedOnboardingModal() {
  const objective = S.pendingOnboardingModalObjective || S.missionObjective;
  const modalRoute = S.pendingOnboardingModalRoute || onboardingModalRouteForObjective(objective);
  S.pendingOnboardingModalObjective = null;
  S.pendingOnboardingModalRoute = null;
  S.onboardingModalGestureArmed = false;
  if (!objective || !isOnboardingObjective(objective)) return;
  if (!onboardingObjectivesMatch(objective, S.missionObjective)) {
    queueOnboardingModalAfterGesture(S.missionObjective);
    return;
  }
  if (modalRoute && S.route !== modalRoute) {
    queueOnboardingModalAfterGesture(objective);
    return;
  }
  maybeShowOnboardingClimateModal(objective);
  maybeShowOnboardingBioModal(objective);
  maybeShowOnboardingHarvestModal(objective);
  maybeShowOnboardingClaimModal(objective);
}

function queueOnboardingModalAfterGesture(objective = S.missionObjective) {
  if (!S.player || !objective || !isOnboardingObjective(objective)) return;
  const [kind] = String(objective.action || '').split(':');
  const modalRoute = onboardingModalRouteForObjective(objective);
  const key = kind === 'terraform'
    ? `onboardingClimateModal:${S.player.id}`
    : kind === 'bio'
      ? `onboardingBioModal:${S.player.id}`
      : kind === 'wait-harvest'
        ? `onboardingHarvestModal:${S.player.id}`
        : kind === 'claim'
          ? `onboardingClaimModal:${S.player.id}`
        : null;
  if (!key || !modalRoute || localStorage.getItem(key)) return;

  S.pendingOnboardingModalObjective = objective;
  S.pendingOnboardingModalRoute = modalRoute;
  if (S.onboardingModalGestureArmed) return;
  S.onboardingModalGestureArmed = true;

  const onGesture = () => {
    document.removeEventListener('pointerdown', onGesture, true);
    document.removeEventListener('touchstart', onGesture, true);
    document.removeEventListener('keydown', onGesture, true);
    setTimeout(showQueuedOnboardingModal, 0);
  };
  document.addEventListener('pointerdown', onGesture, { once: true, capture: true });
  document.addEventListener('touchstart', onGesture, { once: true, capture: true });
  document.addEventListener('keydown', onGesture, { once: true, capture: true });
}

// First-voyage finale: a one-time emotional payoff when the scripted onboarding
// completes. Static content lives in index.html (#onboarding-complete-modal).
function openOnboardingCompleteModal() {
  playUiSound('mission');
  const modal = el('onboarding-complete-modal');
  if (!modal) return;
  const closeBtns = [
    ...modal.querySelectorAll('.onboarding-complete-close-control'),
    el('onboarding-complete-close'),
  ].filter(Boolean);
  const close = () => {
    modal.classList.remove('open');
    closeBtns.forEach(btn => { btn.onclick = null; });
    modal.onclick = null;
  };
  closeBtns.forEach(btn => { btn.onclick = close; });
  modal.onclick = e => {
    if (e.target === modal) close();
  };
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

// Other players' ships visible to us anywhere on the map (sensors vs cloaking), drawn as
// markers. 'contact'-tier entries are anonymous (no owner_id/name); travelling ships carry
// hop fields so the map can interpolate their position.
async function getVisibleShips() {
  return safeFetch('/ships/visible', 'ships');
}

// Read-only detail for another player's ship, gated server-side on sensor identification
// ('intel' tier). Returns the full ShipResponse (modules + owner, no cargo) for the inspection
// view, or throws if the target is out of range. myShipId is the observer's own ship.
async function getReconShip(myShipId, targetShipId) {
  return api('GET', `/ships/${myShipId}/recon/${targetShipId}`);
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
  activeTravelAnim, travelAnimComplete, startEtaTimer, shipDestLabel, shipDestName,
  ownerName, ownerLabel, row, etaRow, capitalBadge,
  withBtn, withScreen, playerColor, el, main,
  esc, spinner, alert_, showTopAlert, clearTopAlert, playUiSound, playMusic, updateSoundButton, updateMusicButton, toggleSound, toggleMusic,
  saveAuth, refreshCurrentPlayer, logout, updateAccountMenu, toggleAccountMenu, closeAccountMenu,
  sortPlanets, register, navigate, navigateBack,
  openNotifDrawer, closeNotifDrawer, markAllRead,
  refreshMissionObjective,
  openTransfer, closeTransfer, confirmTransfer,
  afterLogin, loadShip, getShipOrbitPlanet, safeFetch,
  getShipInventory, getPlanetInventory, renderItemList, getDetectedShips, getVisibleShips, getReconShip,
  wireInventoryItemMenus, openAttackPreviewModal, openConquerPreviewModal,
  openAttackResultModal, openConquerResultModal, openOnboardingCompleteModal,
  syncShipTravelAnimation, onSSEEvent, updateTopbarShipStats,
  BIO_TYPES, BIO_TYPE_LABELS, BIO_TYPE_OPTIONS,
  SHIP_SLOTS, SHIP_SLOT_LABELS, SHIP_SLOT_OPTIONS,
  GAME, loadGameConfig, PLAYER_COLORS,
  rtsIcon, ballColorSwatch, ballColorEmoji, ballQty, ballEtaToAfford,
  SHIP_ARRIVAL_POLL_ATTEMPTS, TOP_ALERT_DURATION_MS,
  STANCE_LABELS, stanceButtonHtml, wireStanceButton,
  onboardingIsComplete,
};
