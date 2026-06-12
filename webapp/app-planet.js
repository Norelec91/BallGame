import {
  S, RT, api, errorMessage, esc, ownerLabel, ownerName, row, etaRow, navigate, el,
  main, alert_, register, loadShip, shipAtPlanet, shipVisuallyTraveling,
  shipEtaSecs, shipDestLabel, startEtaTimer, refreshShipArrival,
  renderItemList, withBtn, withScreen, openAttackPreviewModal, openConquerPreviewModal,
  openAttackResultModal, openConquerResultModal, stanceButtonHtml, wireStanceButton,
  showTopAlert, BIO_TYPE_LABELS,
  syncShipTravelAnimation, onSSEEvent, ballColorSwatch, rtsIcon,
  getShipInventory, getPlanetInventory, getDetectedShips, wireInventoryItemMenus,
  refreshMissionObjective,
  refreshCurrentPlayer,
  ballQty, BALL_COLORS, playUiSound, GAME,
  fmtNumber,
} from './app-core.js';
import { projectPlanetNativeBalls } from './projection.js';
import { moveShipTo } from './app-map.js';

const _planetCanvas = document.createElement('canvas');
_planetCanvas.id = 'planet-canvas';
let _viewerPlanetId = null;

// Permanent off-screen holder — keeps the WebGL context alive across route changes
const _canvasHolder = document.createElement('div');
_canvasHolder.id = 'planet-canvas-holder';
_canvasHolder.style.cssText = 'position:fixed;top:-9999px;left:-9999px;visibility:hidden;pointer-events:none';
document.body.appendChild(_canvasHolder);
_canvasHolder.appendChild(_planetCanvas);

// Re-park the canvas the instant it leaves the DOM for any reason (covers all
// main().innerHTML replacements that bypass withScreen).
new MutationObserver(() => {
  if (!_planetCanvas.isConnected) {
    window.pausePlanetViewer?.();
    _canvasHolder.appendChild(_planetCanvas);
  }
}).observe(document.body, { childList: true, subtree: true });

// Synchronously park the canvas before any innerHTML replacement on #main,
// so the WebGL context is never lost even for a single microtask.
(function() {
  const mainEl = document.getElementById('main');
  if (!mainEl) return;
  const desc = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
  Object.defineProperty(mainEl, 'innerHTML', {
    configurable: true,
    get() { return desc.get.call(this); },
    set(val) {
      if (_planetCanvas.parentElement !== _canvasHolder) {
        window.pausePlanetViewer?.();
        _canvasHolder.appendChild(_planetCanvas);
      }
      desc.set.call(this, val);
    },
  });
})();

const _BIO_CHAIN = [
  { type: 'grass', attr: 'grass', namesAttr: 'grass_names', label: 'Grass' },
  { type: 'plant', attr: 'plants', namesAttr: 'plant_names', label: 'Plants' },
  { type: 'tree', attr: 'trees', namesAttr: 'tree_names', label: 'Trees' },
  { type: 'herbivore', attr: 'herbivores', namesAttr: 'herbivore_names', label: 'Herbivores' },
  { type: 'carnivore', attr: 'carnivores', namesAttr: 'carnivore_names', label: 'Carnivores' },
];
const _LEVEL_RANGES = {
  1: { level: 1, min: 9, max: 89 },
  2: { level: 2, min: 19, max: 79 },
  3: { level: 3, min: 29, max: 69 },
  4: { level: 4, min: 39, max: 59 },
  5: { level: 5, min: 49, max: 51 },
};
// Cost/balance values come from the backend via GAME (see app-core.js) so the
// labels here always match what the server charges.

let _planetBallTimer = null;
let _planetBalls = 0;
let _nativePlanetBalls = 0;

function _stopPlanetBallTimer() {
  if (_planetBallTimer) { clearInterval(_planetBallTimer); _planetBallTimer = null; }
}

function startPlanetBallTimer(p, balls) {
  _stopPlanetBallTimer();
  if (!p?.owner_id) return;

  const production = biosphereDiagnostics(p).production;
  if (production <= 0) return;
  const capacity = p.ball_capacity ?? 0;

  _planetBalls = balls;
  const nativeBalls0 = balls - (S.planetNonNativeBalls || 0);
  _nativePlanetBalls = nativeBalls0;
  const t0 = Date.now();

  _planetBallTimer = setInterval(() => {
    const currentNative = projectPlanetNativeBalls(nativeBalls0, production, t0, capacity, Date.now());
    _nativePlanetBalls = currentNative;
    const current = currentNative + (S.planetNonNativeBalls || 0);
    _planetBalls = current;
    const pct = capacity > 0 ? Math.min(100, Math.round((currentNative / capacity) * 100)) : 0;
    const meterEl = el('planet-balls-meter');
    if (meterEl) meterEl.style.width = `${pct}%`;

    const ballColor = p.ball_color || 'red';
    const invRow = document.querySelector(`#planet-hold-items [data-ball-color="${ballColor}"]`);
    if (invRow) {
      const qtySpan = invRow.querySelector('.item-qty');
      if (qtySpan) qtySpan.textContent = fmtNumber(currentNative);
      invRow.dataset.stackQty = String(currentNative);
      const cargoSpace = S.shipHoldTransferReady === false
        ? 0
        : Math.max(0, Number(S.ship?.hold ?? 0) - Number(S.shipHoldUsed ?? 0));
      invRow.dataset.max = String(Math.floor(Math.max(0, Math.min(currentNative, cargoSpace))));
    }
  }, 2000);
}

function planetCompletionSteps(p) {
  const level = Math.max(0, Math.min(5, Number(p?.level || 0)));
  const stability = Math.max(0, Math.min(5, Number(p?.stability || 0)));
  return { level, stability, done: level + stability, total: 10 };
}

function planetCompletionStyle(p) {
  const steps = planetCompletionSteps(p);
  const angle = Math.round((steps.done / steps.total) * 360);
  return `--planet-completion-angle:${angle}deg;--planet-completion-steps:${steps.done};`;
}

function updatePlanetViewerProgress(p) {
  const viewer = document.querySelector('.planet-viewer');
  if (!viewer || !p) return;
  const steps = planetCompletionSteps(p);
  const angle = Math.round((steps.done / steps.total) * 360);
  viewer.style.setProperty('--planet-completion-angle', `${angle}deg`);
  viewer.style.setProperty('--planet-completion-steps', String(steps.done));
  viewer.setAttribute('title', `Planet completion: ${steps.done}/${steps.total} steps`);
  viewer.setAttribute('aria-label', `Planet completion ${steps.done} of ${steps.total} steps`);
}

function _initPlanetCanvas(p) {
  const slot = document.querySelector('.planet-viewer');
  if (!slot || !window.initPlanetViewer) return;
  slot.appendChild(_planetCanvas);
  window.resumePlanetViewer?.();
  const params = {
    planetId: p.id,
    atmosphere: p.atmosphere,
    temperature: p.temperature,
    grass: p.grass || 0,
    plants: p.plants || 0,
    trees: p.trees || 0,
    hue: p.hue ?? null,
    hue2: p.hue2 ?? null,
    hue3: p.hue3 ?? null,
  };
  if (_viewerPlanetId === null) {
    window.initPlanetViewer(_planetCanvas, params);
  } else if (_viewerPlanetId !== p.id) {
    window.updatePlanetViewer(params);
  }
  _viewerPlanetId = p.id;
  updatePlanetViewerProgress(p);
}

function productionRateLabel(value) {
  const amount = Number(value || 0);
  return `${fmtNumber(amount)} ${amount === 1 ? 'ball' : 'balls'}/second`;
}


function sensoryLabelForPlanetProgress(kind, amount = 1) {
  if (kind === 'level') return 'LEVEL UP';
  return amount > 1 ? `STABILITY +${fmtNumber(amount)}` : 'STABILITY UP';
}

function triggerPlanetSensoryFeedback(kind, amount = 1) {
  const target = kind === 'level'
    ? el('planet-level-chip')
    : (el('planet-stability-val')?.closest('.row') || el('planet-stability-val'));
  if (!target) return;

  target.classList.remove('planet-sensory-rise', 'planet-sensory-level', 'planet-sensory-stability');
  // Restart the animation even when two upgrades happen in quick succession.
  void target.offsetWidth;
  target.classList.add('planet-sensory-rise', kind === 'level' ? 'planet-sensory-level' : 'planet-sensory-stability');
  setTimeout(() => target.classList.remove('planet-sensory-rise', 'planet-sensory-level', 'planet-sensory-stability'), 1050);

  const host = el('planet-command') || main();
  const burst = document.createElement('div');
  burst.className = `planet-sensory-burst planet-sensory-burst-${kind}`;
  burst.innerHTML = `<span>${esc(sensoryLabelForPlanetProgress(kind, amount))}</span>`;
  host.appendChild(burst);
  setTimeout(() => burst.remove(), 1300);

  playUiSound(kind === 'level' ? 'mission' : 'confirm');
  if (navigator?.vibrate) navigator.vibrate(kind === 'level' ? [18, 34, 18] : [14, 22, 14]);
}

function renderPlanetHeaderVitals(p) {
  const diagnostics = biosphereDiagnostics(p);
  const claimed = !!p.owner_id;
  return `
    <div class="row">
      <span class="label">Stability</span>
      <span class="value" id="planet-stability-val">${fmtNumber(diagnostics.stability)}/5</span>
    </div>
    <div class="row">
      <span class="label">Ball</span>
      <span class="value planet-header-ball-value" id="planet-output-val">${renderBallOutput(p.ball_color)}</span>
    </div>
    ${claimed ? `<div class="row">
      <span class="label">Production</span>
      <span class="value" id="planet-production-val">${productionRateLabel(diagnostics.production)}</span>
    </div>` : ''}`;
}

function renderPlanetHeader(p, isOwner, showViewer = true, planetItems = null, shipHere = false) {
  return `
    <div class="section" id="planet-command">
      ${showViewer ? `<div style="display:flex;justify-content:center;padding:8px 0 14px">
        <div class="planet-viewer" style="${planetCompletionStyle(p)}" role="img" aria-label="Planet completion ${planetCompletionSteps(p).done} of ${planetCompletionSteps(p).total} steps"></div>
      </div>` : ''}
      <div class="row">
        <span class="entity-name planet-title-inline">
          <span class="planet-title-name"><span id="planet-name-label">${esc(p.name)}</span>${isOwner ? `<button id="planet-rename-pencil" class="btn btn-ghost btn-icon icon-button" title="Rename">${rtsIcon('edit')}</button>` : ''}</span>
          ${p.is_capital ? `<span class="chip chip-warn planet-capital-inline">${rtsIcon('capital')} Capital</span>` : ''}
          ${p.owner?.novice_protected ? `<span class="chip chip-accent planet-novice-inline" title="Owner under novice protection — cannot be conquered">${rtsIcon('shield')} Novice</span>` : ''}
        </span>
        <span class="chip chip-accent" id="planet-level-chip">Level ${fmtNumber(p.level)}</span>
      </div>
      ${p.owner_id ? `
        <div class="row">
          <span class="label">Owner</span>
          <span class="value" style="display:flex;align-items:center;gap:8px">
            <button id="owner-profile-btn" class="btn btn-ghost owner-profile-btn planet-owner-name-link ${isOwner ? 'text-self' : ''}">${esc(ownerName(p) || 'Unknown')}</button>
          </span>
        </div>` : row('Owner', ownerLabel(p))}
      ${renderPlanetHeaderVitals(p)}
      ${Array.isArray(planetItems) ? `
        <div class="planet-owner-stockpile">
          ${renderPlanetInventoryCard(p, planetItems, shipHere)}
        </div>` : ''}
    </div>`;
}

function planetStatLabel(label, iconName) {
  return `<span class="planet-stat-label">${rtsIcon(iconName, 'planet-stat-icon')}<span class="planet-stat-label-text">${esc(label)}</span></span>`;
}

function climateCenterRatio(value) {
  const numericValue = Math.max(0, Math.min(100, Number(value || 0)));
  return 1 - (Math.abs(numericValue - 50) / 50);
}

function climateMeterColor(value) {
  const t = Math.max(0, Math.min(1, climateCenterRatio(value)));
  const red = [224, 64, 64];
  const yellow = [214, 182, 66];
  const green = [48, 208, 96];
  const mix = (from, to, amount) => from.map((channel, index) => Math.round(channel + ((to[index] - channel) * amount)));
  const rgb = t < 0.5
    ? mix(red, yellow, t / 0.5)
    : mix(yellow, green, (t - 0.5) / 0.5);
  return `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
}

function terraformStatRowV2(id, value, attribute, planet, showTerraform = true) {
  const numericValue = Math.max(0, Math.min(100, Number(value || 0)));
  const meterColor = climateMeterColor(numericValue);
  return `
    <div class="bio-climate-control">
      <div class="bio-climate-control-head">
        <strong id="${id}">${numericValue}/100</strong>
      </div>
      <div class="bio-health-meter climate-value-meter"><span style="width:${numericValue}%;background:${meterColor}"></span></div>
      ${showTerraform ? `<div class="terraform-preview-row" data-terraform-row="${attribute}">
        ${renderTerraformPreviewButton(planet, attribute, false)}
        ${renderTerraformPreviewButton(planet, attribute, true)}
      </div>` : ''}
    </div>`;
}

function calculatePlanetLevel(atmosphere, temperature) {
  const a = Number(atmosphere || 0);
  const t = Number(temperature || 0);
  if (a >= 49 && a <= 51 && t >= 49 && t <= 51) return 5;
  if (a >= 39 && a <= 59 && t >= 39 && t <= 59) return 4;
  if (a >= 29 && a <= 69 && t >= 29 && t <= 69) return 3;
  if (a >= 19 && a <= 79 && t >= 19 && t <= 79) return 2;
  if (a >= 9 && a <= 89 && t >= 9 && t <= 89) return 1;
  return 0;
}

function targetLevelForPlanet(p) {
  const level = calculatePlanetLevel(p.atmosphere, p.temperature);
  return Math.min(5, Math.max(1, level + (level < 5 ? 1 : 0)));
}

function rangeForLevel(level) {
  return _LEVEL_RANGES[Math.min(5, Math.max(1, level))];
}

function inRange(value, range) {
  return value >= range.min && value <= range.max;
}

function distanceToRange(value, range) {
  if (value < range.min) return range.min - value;
  if (value > range.max) return value - range.max;
  return 0;
}

function climateDistance(atmosphere, temperature, range) {
  return distanceToRange(atmosphere, range) + distanceToRange(temperature, range);
}

function climateReadout(p, attribute) {
  const target = rangeForLevel(targetLevelForPlanet(p));
  const viable = rangeForLevel(1);
  const value = Number(p[attribute] || 0);
  const tone = inRange(value, target) ? 'good' : inRange(value, viable) ? 'warn' : 'danger';
  return {
    tone,
    label: `L${fmtNumber(target.level)}: ${fmtNumber(target.min)}-${fmtNumber(target.max)}`,
  };
}

function terraformBlockReason(p) {
  if (!S.ship?.id) return 'No ship available';
  if (!shipAtPlanet(S.ship, p)) return 'Move ship into orbit to terraform';
  if (!S.ship.terraform_id && !S.ship.terraform) return 'Install a terraform module';
  if (p.is_capital && p.owner_id !== S.ship.owner_id) return 'Enemy capitals cannot be terraformed';
  return '';
}

function terraformPreview(p, attribute, increase) {
  const oldValue = Number(p[attribute] || 0);
  const newValue = Math.max(0, Math.min(100, oldValue + (increase ? 1 : -1)));
  const oldLevel = calculatePlanetLevel(p.atmosphere, p.temperature);
  const newAtmosphere = attribute === 'atmosphere' ? newValue : Number(p.atmosphere || 0);
  const newTemperature = attribute === 'temperature' ? newValue : Number(p.temperature || 0);
  const newLevel = calculatePlanetLevel(newAtmosphere, newTemperature);
  const target = rangeForLevel(oldLevel < 5 ? Math.max(1, oldLevel + 1) : 5);
  const oldDistance = climateDistance(p.atmosphere, p.temperature, target);
  const newDistance = climateDistance(newAtmosphere, newTemperature, target);
  const label = attribute === 'atmosphere' ? 'Atmosphere' : 'Temperature';
  const verb = increase ? 'Raise' : 'Lower';
  let tone = 'neutral';

  if (newValue === oldValue) {
    tone = 'danger';
  } else if (newLevel > oldLevel || newDistance < oldDistance) {
    tone = 'good';
  } else if (newLevel < oldLevel) {
    tone = 'danger';
  } else if (newDistance > oldDistance) {
    tone = 'warn';
  }

  const blocked = terraformBlockReason(p);
  return {
    change: `${oldValue}→${newValue}`,
    sign: increase ? '+' : '-',
    tone: blocked ? 'disabled' : tone,
    title: blocked ? blocked : `${verb} ${label}: ${fmtNumber(oldValue)} → ${fmtNumber(newValue)}. Cost: ${fmtNumber(GAME.TERRAFORM_ENERGY_COST)} energy`,
    disabled: !!blocked,
  };
}

function renderTerraformPreviewButton(p, attribute, increase) {
  const preview = terraformPreview(p, attribute, increase);
  return `
    <button class="btn btn-ghost btn-sm terraform-btn terraform-preview-btn terraform-preview-${preview.tone}"
      data-terraform="${attribute}:${increase ? 1 : 0}"
      title="${esc(preview.title)}"
      aria-label="${esc(preview.title)}"
      ${preview.disabled ? 'disabled' : ''}>
      <span class="terraform-btn-sign">${preview.sign}</span>
      <span class="terraform-btn-energy">(${fmtNumber(GAME.TERRAFORM_ENERGY_COST)} ${rtsIcon('battery')})</span>
    </button>`;
}

function refreshPlanetReadouts(p) {
  const levelEl = el('planet-level-chip');
  const atmoEl = el('planet-atmo-val');
  const tempEl = el('planet-temp-val');
  const stabilityEl = el('planet-stability-val');
  const productionEl = el('planet-production-val');
  const outputEl = el('planet-output-val');
  const diagnostics = biosphereDiagnostics(p);
  if (levelEl) levelEl.textContent = `Level ${fmtNumber(p.level)}`;
  if (atmoEl) atmoEl.textContent = `${fmtNumber(p.atmosphere)}/${fmtNumber(100)}`;
  if (tempEl) tempEl.textContent = `${fmtNumber(p.temperature)}/${fmtNumber(100)}`;
  if (stabilityEl) stabilityEl.textContent = `${fmtNumber(diagnostics.stability)}/5`;
  if (productionEl) productionEl.textContent = `${productionRateLabel(diagnostics.production)}`;
  if (outputEl) outputEl.innerHTML = renderBallOutput(p.ball_color);

  ['atmosphere', 'temperature'].forEach(attribute => {
    const row = document.querySelector(`[data-terraform-row="${attribute}"]`);
    if (row) {
      row.innerHTML = `
        ${renderTerraformPreviewButton(p, attribute, false)}
        ${renderTerraformPreviewButton(p, attribute, true)}`;
    }
  });
  wireTerraformButtons(p);
}

function refreshBiospherePanel(p) {
  const panel = el('biosphere-panel');
  if (panel) {
    panel.innerHTML = renderBiosphereHealth(p);
    wireTerraformButtons(p);
    wireBioButtons(p);
    startPlanetBallTimer(p, _planetBalls);
  }
  refreshPlanetReadouts(p);
  updatePlanetViewerProgress(p);
  _planetActionGateKey = planetActionGateKey(p);
}

// Live re-evaluation of the energy/presence-gated terraform & biosphere controls.
// Their disabled state is derived from live ship state (orbit presence, terraform module,
// energy >= BIO_ENERGY_COST), but the panel only re-renders on SSE 'ship'/'planet' events
// or a view switch. Off-tick, app-core's client-side energy projection climbs in the topbar
// while these buttons stay frozen, so the player has to bounce to the ship view and back to
// terraform/add bio. While the planet screen is open we recompute the gate each second and
// re-render only when it actually flips — mirroring the ship screen's vitals timer reacting
// to projected energy crossing a threshold. Re-rendering only on a flip avoids resetting the
// ball-production timer every second.
let _planetActionTimer = null;
let _planetActionGateKey = null;

function planetActionGateKey(p) {
  const s = S.ship;
  if (!s || !p) return 'none';
  const here = shipAtPlanet(s, p) ? 1 : 0;
  const terraformer = (s.terraform_id || s.terraform) ? 1 : 0;
  const energyOk = Number(s.energy || 0) >= GAME.BIO_ENERGY_COST ? 1 : 0;
  return `${here}:${terraformer}:${energyOk}`;
}

function _stopPlanetActionTimer() {
  if (_planetActionTimer) { clearInterval(_planetActionTimer); _planetActionTimer = null; }
}

function startPlanetActionTimer(p) {
  _stopPlanetActionTimer();
  if (!p) return;
  _planetActionGateKey = planetActionGateKey(p);
  _planetActionTimer = setInterval(() => {
    if (S.route !== 'planet' || !S.currentPlanet || !el('biosphere-panel')) { _stopPlanetActionTimer(); return; }
    if (planetActionGateKey(S.currentPlanet) !== _planetActionGateKey) refreshBiospherePanel(S.currentPlanet);
  }, 1000);
}

async function refreshAndNavigateToPlanet(planetId) {
  const fresh = await api('GET', `/planets/${planetId}`);
  S.currentPlanet = fresh;
  navigate('planet', { planet: fresh });
}

// ── Screen: Planet ─────────────────────────────────────────────────────────────

function summarizePlanetInventory(items = []) {
  const total = (items || []).reduce((sum, item) => sum + Number(item.quantity || 0), 0);
  let resources = 0;
  let modules = 0;
  let consumables = 0;
  let other = 0;

  (items || []).forEach(item => {
    const qty = Number(item.quantity || 0);
    if (qty <= 0) return;
    const type = String(item.type || '').toLowerCase();
    const name = String(item.name || item.item_name || '').toLowerCase();
    if (type === 'module') modules += qty;
    else if (item.usable || type === 'consumable') consumables += qty;
    else if (type === 'resource' || type === 'ball' || BALL_COLORS.includes(type) || name.includes('ball')) resources += qty;
    else other += qty;
  });

  const parts = [];
  if (resources) parts.push(`${fmtNumber(resources)} resources`);
  if (modules) parts.push(`${fmtNumber(modules)} modules`);
  if (consumables) parts.push(`${fmtNumber(consumables)} consumables`);
  if (other) parts.push(`${fmtNumber(other)} other`);
  return { total, label: parts.length ? parts.slice(0, 3).join(' · ') : 'Storage empty' };
}

function renderPlanetInventoryCard(p, items = [], shipHere = false) {
  const summary = summarizePlanetInventory(items);
  const capacity = p.ball_capacity ?? 0;
  const pct = capacity > 0 ? Math.min(100, Math.round((summary.total / capacity) * 100)) : 0;
  const tone = pct > 90 ? 'blocking' : pct > 70 ? 'limiting' : 'ready';
  S.planetInventorySummary = summary;
  S.planetInventoryItems = items;
  return `
    <button type="button" class="vitals-step vitals-hold-card planet-hold-card is-${tone}" id="planet-hold-card" aria-haspopup="dialog" aria-label="Manage deposit">
      <div class="hold-card-shell">
        <div class="hold-card-main">
          <div class="bio-health-top"><span>${rtsIcon('unload')} Deposit</span></div>
          <div class="bio-health-count${summary.total > capacity ? ' hold-over' : ''}">${fmtNumber(summary.total)} / ${fmtNumber(capacity)} units</div>
          <div class="bio-health-meter"><span style="width:${pct}%"></span></div>
        </div>
      </div>
    </button>`;
}

async function refreshShipHoldStateForTransfer() {
  if (!S.ship?.id) {
    S.shipHoldUsed = 0;
    S.shipHoldTransferReady = false;
    return [];
  }

  try {
    const items = await getShipInventory(S.ship.id);
    S.shipHoldUsed = items.reduce((total, item) => total + Number(item.quantity || 0), 0);
    S.shipHoldTransferReady = true;
    return items;
  } catch (e) {
    S.shipHoldTransferReady = false;
    console.warn('refreshShipHoldStateForTransfer:', e);
    return [];
  }
}

function planetInventoryMenuHandlers() {
  return {
    destroy: async (instanceId, quantity) => {
      if (!S.currentPlanet?.id) return;
      try {
        await api('POST', `/planets/${S.currentPlanet.id}/destroy-item`, { instance_id: instanceId, quantity });
        await refreshPlanetInventoryCardAndModal();
      } catch (e) {
        showTopAlert('err', errorMessage(e));
      }
    },
  };
}

async function refreshPlanetInventoryCardAndModal() {
  if (!S.currentPlanet?.id) return [];
  if (S.currentPlanet.owner_id !== S.player?.id) {
    S.planetInventoryItems = [];
    S.planetInventorySummary = null;
    S.planetInventoryTransferReady = false;
    return [];
  }
  // Fetch the planet deposit and (when the ship is in orbit) the ship hold in parallel,
  // so the modal's "Loading deposit..." spans one round-trip instead of two serial ones.
  const shipHere = shipAtPlanet(S.ship, S.currentPlanet);
  const [items] = await Promise.all([
    getPlanetInventory(S.currentPlanet.id),
    shipHere ? refreshShipHoldStateForTransfer() : Promise.resolve(),
  ]);
  const summary = summarizePlanetInventory(items);
  S.planetInventorySummary = summary;
  S.planetInventoryItems = items;
  const canTransferToShip = shipHere && S.shipHoldTransferReady !== false;

  const card = el('planet-hold-card');
  if (card) {
    const capacity = S.currentPlanet?.ball_capacity ?? 0;
    const pct = capacity > 0 ? Math.min(100, Math.round((summary.total / capacity) * 100)) : 0;
    const count = card.querySelector('.bio-health-count');
    if (count) {
      count.textContent = `${fmtNumber(summary.total)} / ${fmtNumber(capacity)} units`;
      count.classList.toggle('hold-over', summary.total > capacity);
    }
    const meter = card.querySelector('.bio-health-meter span');
    if (meter) meter.style.width = `${pct}%`;
    card.classList.toggle('is-ready', pct <= 70);
    card.classList.toggle('is-limiting', pct > 70 && pct <= 90);
    card.classList.toggle('is-blocking', pct > 90);
  }

  const modal = el('planet-hold-modal');
  const itemsEl = el('planet-hold-items');
  if (modal?.classList.contains('open') && itemsEl) {
    itemsEl.innerHTML = renderItemList(items, 'planet', canTransferToShip ? S.currentPlanet.id : null);
    wireInventoryItemMenus(itemsEl, planetInventoryMenuHandlers());
  }

  const totalEl = el('planet-hold-total');
  if (totalEl) totalEl.textContent = `${fmtNumber(summary.total)} units`;
  return items;
}

function ensurePlanetHoldModal() {
  let modal = el('planet-hold-modal');
  if (modal) return modal;

  modal = document.createElement('div');
  modal.id = 'planet-hold-modal';
  modal.className = 'rts-modal hold-modal';
  modal.setAttribute('aria-hidden', 'true');
  modal.innerHTML = `
    <div id="planet-hold-box" class="rts-modal-box" role="dialog" aria-modal="true" aria-labelledby="planet-hold-title">
      <div class="rts-modal-header">
        <div id="planet-hold-title" class="rts-modal-title">
          <span class="rts-modal-title-text">DEPOSIT</span>
        </div>
        <button type="button" class="btn btn-ghost btn-icon rts-modal-close planet-hold-close-control" id="planet-hold-close" aria-label="Close">${rtsIcon('close')}</button>
      </div>
      <div id="planet-hold-items" class="rts-modal-body planet-hold-modal-body"></div>
      <div id="planet-hold-compose" class="rts-modal-compose">
        <div id="planet-hold-total" class="rts-modal-status" aria-live="polite">${fmtNumber(0)} units</div>
      </div>
    </div>
  `;
  document.body.appendChild(modal);
  wirePlanetHoldModal();
  return modal;
}

function wirePlanetHoldModal() {
  const modal = el('planet-hold-modal');
  if (!modal) return;

  const closeBtn = el('planet-hold-close');
  if (closeBtn) closeBtn.onclick = closePlanetHoldModal;

  modal.onclick = (ev) => {
    if (ev.target === modal) closePlanetHoldModal();
  };

}

async function openPlanetHoldModal() {
  if (!S.currentPlanet?.id) return;

  const modal = ensurePlanetHoldModal();
  const itemsEl = el('planet-hold-items');
  const totalEl = el('planet-hold-total');

  modal.classList.add('open');
  modal.setAttribute('aria-hidden', 'false');

  if (itemsEl) itemsEl.innerHTML = '<div class="text-muted">Loading deposit...</div>';

  try {
    const items = await refreshPlanetInventoryCardAndModal();
    const summary = summarizePlanetInventory(items);
    if (totalEl) totalEl.textContent = `${fmtNumber(summary.total)} units`;
    if (itemsEl) {
      const canTransferToShip = shipAtPlanet(S.ship, S.currentPlanet) && S.shipHoldTransferReady !== false;
      itemsEl.innerHTML = renderItemList(items, 'planet', canTransferToShip ? S.currentPlanet.id : null);
      wireInventoryItemMenus(itemsEl, planetInventoryMenuHandlers());
    }
  } catch (e) {
    if (itemsEl) itemsEl.innerHTML = `<div class="alert alert-err">${esc(errorMessage(e, 'Unable to load deposit'))}</div>`;
  }
}

function closePlanetHoldModal() {
  const modal = el('planet-hold-modal');
  if (!modal) return;
  modal.classList.remove('open');
  modal.setAttribute('aria-hidden', 'true');
  if (S.missionObjective) refreshMissionObjective().catch(() => {});
}

function wirePlanetInventoryCard() {
  const card = el('planet-hold-card');
  if (card) card.onclick = () => openPlanetHoldModal();
}

register('planet', async ({ planet } = {}) => {
  const traveling = shipVisuallyTraveling(S.ship);
  let p = planet || S.currentPlanet;

  // Planet Detail selection rules:
  // - docked/orbiting + no explicit selection: default to the planet under the ship;
  // - travelling + no selection: show only the neutral empty state;
  // - travelling + selected planet: keep showing that planet.
  if (!p && !traveling) {
    p = await getShipOrbitPlanet(S.ship);
  }

  if (!p) {
    main().innerHTML = '<div class="section text-muted">NO PLANET SELECTED</div>';
    return;
  }
  S.currentPlanet = p;

  const shipHere = shipAtPlanet(S.ship, p);
  const isOwner  = p.owner_id === S.player?.id;

  if (!shipHere && !isOwner) {
    renderEnemyPlanetDetail(p, false);
    return;
  }


  let planetItems = [];
  let claimShipItems = [];
  try {
    const pd = await api('GET', `/planets/${p.id}`);
    S.currentPlanet = pd;
    const pdIsOwner = pd.owner_id === S.player?.id;
    if (pdIsOwner) planetItems = await getPlanetInventory(pd.id);
    if (shipHere) {
      const sd = S.ship ? await api('GET', `/ships/${S.ship.id}`) : null;
      if (sd) S.ship = syncShipTravelAnimation(sd);
      if (pd.owner_id && !pdIsOwner) {
        const shipItems = S.ship?.id ? await getShipInventory(S.ship.id) : [];
        renderEnemyPlanetDetail(pd, true, shipItems);
        return;
      }
      if (!pd.owner_id && S.ship?.id) {
        claimShipItems = await getShipInventory(S.ship.id);
      }
    }
  } catch (e) {
    main().innerHTML = alert_('err', errorMessage(e));
    return;
  }

  const fp = S.currentPlanet;
  const fpIsOwner = fp.owner_id === S.player?.id;
  const fpShipHere = shipAtPlanet(S.ship, fp);
  S.planetInventoryItems = planetItems;

  main().innerHTML = `
    ${renderPlanetHeader(fp, fpIsOwner, true, planetItems, fpShipHere)}

    <div id="planet-mgmt"></div>

    ${(fpIsOwner || fpShipHere) ? `
    <div class="section" id="planet-biosphere-section">
      <div class="card-title secondary-title">BIOLOGY</div>
      <div id="biosphere-panel" class="planet-biosphere-block">
        ${renderBiosphereHealth(fp)}
      </div>
    </div>` : ''}

  `;

  _initPlanetCanvas(fp);
  buildPlanetMgmt(fp, fpIsOwner, claimShipItems);
  initPlanetHeaderRename(fp);
  const ownerProfileBtn = el('owner-profile-btn');
  if (ownerProfileBtn) ownerProfileBtn.onclick = () => navigate('player-profile', {
    player_id: fp.owner_id,
    username: fp.owner?.username || ownerName(fp),
  });

  S.onTransferComplete = async () => {
    if (!S.currentPlanet) return;
    const items = await refreshPlanetInventoryCardAndModal();
    const _nativeBalls = ballQty(items, S.currentPlanet.ball_color || 'red');
    const _totalBalls  = BALL_COLORS.reduce((s,c) => s + ballQty(items, c), 0);
    S.planetNonNativeBalls = _totalBalls - _nativeBalls;
    startPlanetBallTimer(S.currentPlanet, _totalBalls);
    if (S.ship?.id) await loadShip();
    await refreshMissionObjective().catch(() => {});
  };

  wirePlanetInventoryCard();
  const _fpNativeBalls = ballQty(planetItems, fp.ball_color || 'red');
  const _fpTotalBalls  = BALL_COLORS.reduce((s,c) => s + ballQty(planetItems, c), 0);
  S.planetNonNativeBalls = _fpTotalBalls - _fpNativeBalls;
  startPlanetBallTimer(fp, _fpTotalBalls);
  startPlanetActionTimer(fp);
});

function applyPlanetSSEUpdate(data) {
  if (!S.currentPlanet || S.currentPlanet.id !== data.id) return;
  Object.assign(S.currentPlanet, data);
  if (data.balls !== undefined) {
    startPlanetBallTimer(S.currentPlanet, data.balls + (S.planetNonNativeBalls || 0));
    return;
  }
  buildPlanetMgmt(S.currentPlanet, S.currentPlanet.owner_id === S.player?.id);
  refreshBiospherePanel(S.currentPlanet);
  if (window.updatePlanetViewer) {
    window.updatePlanetViewer({
      atmosphere: data.atmosphere, temperature: data.temperature,
      grass: data.grass || 0, plants: data.plants || 0, trees: data.trees || 0,
    });
  }
  refreshMissionObjective().catch(() => {});
}

const _BIO_SPECIES_MAX = 5;

function bioCount(p, step) {
  return Math.max(0, Math.min(_BIO_SPECIES_MAX, Number(p[step.attr] || 0)));
}

function currentBioLimit(p) {
  return calculatePlanetLevel(p.atmosphere, p.temperature);
}

function biosphereDiagnostics(p) {
  const level = currentBioLimit(p);
  const stability = Math.max(0, Number(p.stability || 0));
  const production = p.production_rate ?? 0;
  const missing = _BIO_CHAIN.find(step => bioCount(p, step) < 1);
  const weakest = _BIO_CHAIN.reduce((current, step) => {
    if (!current) return step;
    return bioCount(p, step) < bioCount(p, current) ? step : current;
  }, null);
  let tone = 'good';
  let bioType = null;

  if (level < 1) {
    tone = 'danger';
  } else if (missing) {
    tone = 'danger';
    bioType = missing.type;
  } else if (stability < level && weakest) {
    tone = 'warn';
    bioType = weakest.type;
  }

  return { level, stability, production, tone, bioType };
}

function renderClimateHealthStep(p) {
  return `
    <div class="bio-health-step bio-climate-step is-ready">
      <div class="bio-health-top">
        <span>Atmosphere</span>
      </div>
      ${terraformStatRowV2('planet-atmo-val', p.atmosphere, 'atmosphere', p, true)}
    </div>
    <div class="bio-health-step bio-climate-step is-ready">
      <div class="bio-health-top">
        <span>Temperature</span>
      </div>
      ${terraformStatRowV2('planet-temp-val', p.temperature, 'temperature', p, true)}
    </div>`;
}

function bioPrerequisiteReason(p, step) {
  if (step.type === 'herbivore') {
    const nextCount = bioCount(p, step) + 1;
    const missing = [
      Number(p.grass || 0) < nextCount ? 'grass' : '',
      Number(p.plants || 0) < nextCount ? 'plants' : '',
      Number(p.trees || 0) < nextCount ? 'trees' : '',
    ].filter(Boolean);
    if (missing.length) return `Needs ${missing.join('/')}`;
  } else if (step.type === 'carnivore') {
    if (bioCount(p, step) + 1 > Number(p.herbivores || 0)) return 'Needs herbivores';
  }
  return '';
}

function bioActionState(p, step, diagnostics) {
  const count = bioCount(p, step);
  const speciesLabel = BIO_TYPE_LABELS[step.type] || step.label;
  const recommended = step.type === diagnostics.bioType;
  let disabledReason = '';

  if (!recommended) disabledReason = 'Not current upgrade';
  else if (diagnostics.level < 1) disabledReason = 'Climate blocked';
  else if (count >= diagnostics.level) disabledReason = 'Limit reached';
  else disabledReason = bioPrerequisiteReason(p, step);

  if (recommended && !disabledReason) {
    if (!S.ship?.id) disabledReason = 'No ship';
    else if (!shipAtPlanet(S.ship, p)) disabledReason = 'Ship away';
    else if (!S.ship.terraform_id && !S.ship.terraform) disabledReason = 'Need terraformer';
    else if (Number(S.ship.energy || 0) < GAME.BIO_ENERGY_COST) disabledReason = 'Need energy';
  }

  const disabled = !!disabledReason;
  return {
    hidden: disabled || !recommended,
    disabled,
    recommended,
    label: `Add ${speciesLabel}`,
    metaHtml: `(${fmtNumber(GAME.BIO_ENERGY_COST)} ${rtsIcon('battery')})`,
    title: `Add ${speciesLabel} for ${fmtNumber(GAME.BIO_ENERGY_COST)} energy`,
  };
}

function renderBioActionButton(p, step, diagnostics) {
  const action = bioActionState(p, step, diagnostics);
  if (action.hidden) return '';
  const classes = [
    'btn',
    'btn-ghost',
    'btn-sm',
    'bio-add-btn',
    action.recommended ? 'is-recommended' : '',
  ].filter(Boolean).join(' ');
  return `
    <button type="button" class="${classes}"
      data-bio-add="${step.type}"
      title="${esc(action.title)}"
      aria-label="${esc(action.title)}"
      ${action.disabled ? 'disabled' : ''}>
      <span>${esc(action.label)}</span>
      ${action.metaHtml ? `<strong>${action.metaHtml}</strong>` : ''}
    </button>`;
}

function ballOutputName(color) {
  const c = String(color || 'red').trim() || 'red';
  return `${c.charAt(0).toUpperCase()}${c.slice(1)} Ball`;
}

function renderBallOutput(color) {
  return `
    <span class="bio-output-item">
      <span>${esc(ballOutputName(color))}</span>
      ${ballColorSwatch(color, 'bio-output-ball')}
    </span>`;
}

function renderBioHealthStep(p, step, diagnostics) {
  const count = bioCount(p, step);
  const target = Math.max(1, diagnostics.level);
  let tone = 'ready';
  if (diagnostics.level < 1) {
    tone = 'waiting';
  } else if (count <= 0) {
    tone = step.type === diagnostics.bioType ? 'blocking' : 'waiting';
  } else if (count === diagnostics.stability && diagnostics.stability < diagnostics.level) {
    tone = 'limiting';
  } else if (count < target) {
    tone = 'limiting';
  }
  const displayTarget = _BIO_SPECIES_MAX;
  const displayCount = Math.max(0, Math.min(_BIO_SPECIES_MAX, count));
  const fill = Math.max(0, Math.min(100, Math.round((displayCount / displayTarget) * 100)));
  const recommendedClass = step.type === diagnostics.bioType ? ' is-recommended' : '';
  return `
    <div class="bio-health-step is-${tone}${recommendedClass}">
      <div class="bio-health-top">
        <span>${planetStatLabel(step.label, ({ grass: 'grass', plant: 'plant', tree: 'tree', herbivore: 'herbivore', carnivore: 'carnivore' }[step.type] || 'bio'))}</span>
      </div>
      <div class="bio-health-count">${displayCount}/${displayTarget}</div>
      <div class="bio-health-meter"><span style="width:${fill}%"></span></div>
      ${renderBioActionButton(p, step, diagnostics)}
    </div>`;
}

function renderBiosphereHealth(p) {
  const diagnostics = biosphereDiagnostics(p);
  return `
    <div id="biosphere-health" class="biosphere-health">
      <div class="bio-health-steps biosphere-card-grid">
        ${renderClimateHealthStep(p)}
        ${_BIO_CHAIN.map(step => renderBioHealthStep(p, step, diagnostics)).join('')}
      </div>
    </div>`;
}

// Claim is a cargo-paid action like ship upgrade/repair: show the red-ball cost in
// parentheses, or "(LOAD <deficit>)" when the hold can't cover it. Mirrors app-ship _costOrLoad.
function _claimCostLabel(cost, haveRed) {
  if ((haveRed ?? 0) >= cost) {
    return `<span class="action-cost">(${fmtNumber(cost)} ${ballColorSwatch('red', 'cost-ball')})</span>`;
  }
  const deficit = cost - (haveRed ?? 0);
  return `<span class="action-cost cost-load">(LOAD ${fmtNumber(deficit)} ${ballColorSwatch('red', 'cost-ball')})</span>`;
}

function buildPlanetMgmt(p, isOwner, shipItems = []) {
  const box = el('planet-mgmt');
  if (!box) return;
  let html = '';

  if (isOwner) {
  } else if (!p.owner_id) {
    const cost = GAME.CLAIM_RED_BALL_COST;
    const haveRed = ballQty(shipItems, 'red');
    html += `
      <div class="section">
        <div class="card-title secondary-title">CLAIM</div>
        <div class="form-group" style="margin-bottom:8px">
          <label>Planet name</label>
          <input type="text" id="claim-name" maxlength="32">
        </div>
        <button class="btn btn-primary btn-full" id="claim-btn">Claim ${_claimCostLabel(cost, haveRed)}</button>
      </div>`;
  }

  box.innerHTML = html;

  wireTerraformButtons(p);
  wireBioButtons(p);
  const colBtn = el('claim-btn');
  if (colBtn) colBtn.onclick = () => doClaim(p);
}

function wireTerraformButtons(p) {
  document.querySelectorAll('[data-terraform]').forEach(btn => {
    btn.onclick = () => {
      if (btn.disabled) return;
      const [attribute, increase] = btn.dataset.terraform.split(':');
      doTerraform(p, attribute, increase === '1');
    };
  });
}

function wireBioButtons(p) {
  document.querySelectorAll('[data-bio-add]').forEach(btn => {
    btn.onclick = () => {
      if (btn.disabled) return;
      doBuyBio(p, btn.dataset.bioAdd);
    };
  });
}

function initPlanetHeaderRename(p) {
  const pencil = el('planet-rename-pencil');
  if (!pencil) return;
  pencil.onclick = () => {
    const label = el('planet-name-label');
    const currentName = label.textContent;
    const input = document.createElement('input');
    input.type = 'text';
    input.maxLength = 32;
    input.value = currentName;
    input.className = 'rename-input';
    const ok = document.createElement('button');
    ok.innerHTML = rtsIcon('ok');
    ok.className = 'btn btn-primary btn-icon rename-control rename-ok';
    const cancel = document.createElement('button');
    cancel.innerHTML = rtsIcon('close');
    cancel.className = 'btn btn-ghost btn-icon rename-control rename-cancel';
    const editWrap = document.createElement('span');
    editWrap.className = 'rename-inline-editor';
    editWrap.append(input, ok, cancel);
    label.replaceWith(editWrap);
    pencil.remove();
    input.focus();
    input.select();

    const revert = () => {
      const restored = document.createElement('span');
      restored.id = 'planet-name-label';
      restored.textContent = currentName;
      editWrap.replaceWith(restored);
      restored.after(pencil);
    };

    const save = async () => {
      const name = input.value.trim();
      if (!name || name === currentName) { revert(); return; }
      try {
        await api('PUT', `/planets/${p.id}`, { name });
        const newLabel = document.createElement('span');
        newLabel.id = 'planet-name-label';
        newLabel.textContent = name;
        editWrap.replaceWith(newLabel);
        newLabel.after(pencil);
        p.name = name;
        if (S.currentPlanet) S.currentPlanet.node = { ...S.currentPlanet.node, name };
      } catch (e) {
        showTopAlert('err', errorMessage(e));
        revert();
      }
    };

    ok.onclick = save;
    cancel.onclick = revert;
    input.onkeydown = e => { if (e.key === 'Enter') save(); else if (e.key === 'Escape') revert(); };
  };
}


const _BIO_ATTRS = {
  grass:     ['grass',      'grass_names'],
  plant:     ['plants',     'plant_names'],
  tree:      ['trees',      'tree_names'],
  herbivore: ['herbivores', 'herbivore_names'],
  carnivore: ['carnivores', 'carnivore_names'],
};

async function doBuyBio(p, bio_type) {
  if (!bio_type) return;
  if (!S.ship?.id) {
    showTopAlert('err', 'No ship available');
    return;
  }
  try {
    const oldStability = Number(p.stability ?? biosphereDiagnostics(p).stability ?? 0);
    const r = await api('POST', `/planets/${p.id}/buy-bio`, { ship_id: S.ship.id, bio_type });
    const [countAttr, namesAttr] = _BIO_ATTRS[bio_type] || [];
    if (countAttr) {
      p[countAttr] = r.count;
      if (Number.isFinite(r.new_stability)) p.stability = r.new_stability;
      if (!p[namesAttr]) p[namesAttr] = [];
      p[namesAttr] = [...p[namesAttr], r.name];
      if (S.currentPlanet) {
        S.currentPlanet[countAttr] = r.count;
        if (Number.isFinite(r.new_stability)) S.currentPlanet.stability = r.new_stability;
        S.currentPlanet[namesAttr] = p[namesAttr];
      }
    }
    refreshBiospherePanel(p);
    const newStability = Number(p.stability ?? r.new_stability ?? biosphereDiagnostics(p).stability ?? 0);
    if (newStability > oldStability) triggerPlanetSensoryFeedback('stability', newStability - oldStability);
    if (window.updatePlanetViewer) {
      window.updatePlanetViewer({
        atmosphere: p.atmosphere, temperature: p.temperature,
        grass: p.grass || 0, plants: p.plants || 0, trees: p.trees || 0,
      });
    }
    if (S.ship?.id) await loadShip();
    await refreshMissionObjective().catch(() => {});
  } catch (e) {
    showTopAlert('err', errorMessage(e));
  }
}

async function doClaim(p) {
  const name = el('claim-name').value.trim();
  if (!name || !S.ship) return;
  try {
    await api('POST', `/planets/${p.id}/claim`, { ship_id: S.ship.id, name });
    await refreshCurrentPlayer().catch(() => {});
    await loadShip();
    await refreshMissionObjective().catch(() => {});
    await refreshAndNavigateToPlanet(p.id);
  } catch (e) {
    showTopAlert('err', errorMessage(e));
  }
}




async function doTerraform(p, attribute, increase) {
  try {
    const previousLevel = Number(p.level ?? calculatePlanetLevel(p.atmosphere, p.temperature) ?? 0);
    const r = await api('POST', `/planets/${p.id}/terraform`, {
      ship_id: S.ship.id, attribute, increase, steps: 1,
    });

    // Fetch fresh planet data so vegetation clamped by the server is reflected
    const fresh = await api('GET', `/planets/${p.id}`);
    Object.assign(p, fresh);
    if (S.currentPlanet) Object.assign(S.currentPlanet, fresh);

    // Refresh ship energy first (terraforming just spent some) so the energy-gated terraform/
    // biosphere controls re-render against the new value instead of staying stale until the tick.
    if (S.ship?.id) await loadShip();

    refreshBiospherePanel(fresh);
    const nextLevel = Number(fresh.level ?? r.new_level ?? calculatePlanetLevel(fresh.atmosphere, fresh.temperature) ?? 0);
    if (nextLevel > previousLevel) triggerPlanetSensoryFeedback('level', nextLevel - previousLevel);

    // Update planet viewer in-place (no re-init, renderer/camera/controls stay alive)
    if (window.updatePlanetViewer) {
      window.updatePlanetViewer({
        atmosphere: fresh.atmosphere,
        temperature: fresh.temperature,
        grass: fresh.grass || 0,
        plants: fresh.plants || 0,
        trees: fresh.trees || 0,
      });
    }

    await refreshMissionObjective().catch(() => {});
  } catch (e) {
    showTopAlert('err', errorMessage(e));
  }
}


// ── Screen: Attack ship ─────────────────────────────────────────────────────
function registerCombatScreen(routeName, { title, emptyMsg, filterFn = null, cardSubFn, btnClass, btnStyle, btnLabel, apiSuffix, useStancePicker = false }) {
  register(routeName, async ({ planet } = {}) => {
    await withScreen(async () => {
      const detected = S.ship?.id ? await getDetectedShips(S.ship.id) : [];
      const base = detected
        .map(entry => ({ ...entry.ship, _tier: entry.tier || 'intel' }))
        .filter(s => s.id !== S.ship?.id && (!planet?.node_id || s.current_node_id === planet.node_id));
      const targets = filterFn ? base.filter(filterFn) : base;
      if (!targets.length) {
        main().innerHTML = `<div class="section text-muted">${emptyMsg}</div>`;
        return;
      }
      main().innerHTML = `
        <div class="section"><div class="card-title">${title}</div></div>
        ${targets.map(s => `
          <div class="card combat-target-card" style="margin:8px 14px">
            <div class="card-title">${esc(s.name)}</div>
            <div class="card-sub">${cardSubFn(s)}</div>
            <button class="btn ${btnClass} btn-full"${btnStyle ? ` style="${btnStyle}"` : ''} data-tid="${s.id}">${btnLabel}</button>
          </div>`).join('')}
      `;
      main().addEventListener('click', (e) => {
        const btn = e.target.closest('[data-tid]');
        if (!btn) return;
        const targetShipId = parseInt(btn.dataset.tid, 10);
        const targetShip = targets.find(s => String(s.id) === String(targetShipId)) || { id: targetShipId };
        const extraBody = useStancePicker ? { stance: S.ship.stance || 'defensive' } : {};
        openAttackPreviewModal(targetShip, async confirmBtn => {
          await withBtn(confirmBtn || btn, async () => {
            const r = await api('POST', `/ships/${S.ship.id}/${apiSuffix}`, { target_ship_id: targetShipId, ...extraBody });
            await loadShip();
            openAttackResultModal(r, targetShip.name || 'target');
          });
        });
      }, { signal: RT.screenAbort.signal });
    });
  });
}

registerCombatScreen('attack-ship', {
  title: `${rtsIcon('attack')} Attack ship`,
  emptyMsg: 'No enemy ships in orbit.',
  cardSubFn: s => `HP: ${fmtNumber(s.hp)}/${fmtNumber(s.hull)} · Owner: ${esc(ownerName(s) || '?')}`,
  btnClass: 'btn-danger',
  btnStyle: null,
  btnLabel: `${rtsIcon('attack')} Attack`,
  apiSuffix: 'attack-ship',
  useStancePicker: true,
});


// ── Screen: Empty space ────────────────────────────────────────────────────────
function renderEmptySpace(planet) {
  const traveling = shipVisuallyTraveling(S.ship);
  const etaSecs = traveling ? shipEtaSecs(S.ship) : 0;
  const orbitPlanet = S.ship && !traveling ? S.planets.find(p => p.node_id === S.ship.current_node_id) : null;

  main().innerHTML = `
    <div class="section">
      <div class="card-title secondary-title" style="margin-bottom:6px">EMPTY SPACE</div>
      ${S.ship ? `
        ${row('HP', `${fmtNumber(S.ship.hp)}/${fmtNumber(S.ship.hull)}`)}
        ${traveling ? `${etaRow(etaSecs)}` : ''}
      ` : '<div class="text-muted">No ship registered.</div>'}
    </div>
    ${planet ? `
    <div class="section">
      <div class="card-title secondary-title" style="margin-bottom:6px">NEARBY PLANET</div>
      <div class="row"><span class="label">${esc(planet.name)}</span><span class="chip">Level ${fmtNumber(planet.level)}</span></div>
      <div class="row"><span class="label">Your ship is not in orbit</span><span></span></div>
      ${S.ship ? `<button class="btn btn-primary btn-full" id="empty-move-btn">${rtsIcon('ship')} Move here</button>` : ''}
    </div>` : ''}
  `;
  if (traveling && S.ship) startEtaTimer(S.ship.final_arrival_epoch_seconds || S.ship.arrival_epoch_seconds);
  const moveBtn = el('empty-move-btn');
  if (moveBtn) moveBtn.onclick = () => moveShipTo(planet);
}

function renderEnemyPlanetDetail(p, canAct, shipItems = []) {
  const conquerDisabled = p.is_capital ? 'disabled' : '';
  const conquerHint = p.is_capital ? 'Enemy capitals cannot be conquered' : '';
  main().innerHTML = `
    ${renderPlanetHeader(p, false, true)}
    ${canAct ? `
    <div class="section">
      <div class="card-title secondary-title">CONQUER</div>
      <div class="text-muted" style="margin-bottom:8px">${esc(conquerHint)}</div>
      <button class="btn btn-danger btn-full" id="conquer-btn" type="button" ${conquerDisabled}>${rtsIcon('attack')} Conquer</button>
      ${stanceButtonHtml('planet-stance-btn', 'planet-stance-label')}
    </div>` : ''}
    <div class="section">
      <div class="card-title secondary-title">BIOLOGY</div>
      <div id="biosphere-panel" class="planet-biosphere-block">${renderBiosphereHealth(p)}</div>
    </div>
  `;
  _initPlanetCanvas(p);
  if (canAct) {
    const conquerBtn = el('conquer-btn');
    if (conquerBtn && !p.is_capital) conquerBtn.onclick = () => doConquer(p);
    wireStanceButton('planet-stance-btn', 'planet-stance-label');
    wireTerraformButtons(p);
    wireBioButtons(p);
  }
}

async function doConquer(p) {
  if (!S.ship?.id) {
    showTopAlert('err', 'No ship available');
    return;
  }
  openConquerPreviewModal(p, async () => {
    const r = await api('POST', `/planets/${p.id}/conquer`, { ship_id: S.ship.id });
    await loadShip();
    if (r?.success === false) {
      openConquerResultModal(r, p.name || 'planet');
    } else {
      await refreshCurrentPlayer().catch(() => {});
      await refreshMissionObjective().catch(() => {});
      await refreshAndNavigateToPlanet(p.id);
      openConquerResultModal(r, p.name || 'planet');
    }
  });
}

onSSEEvent('planet', (data) => {
  if (S.route === 'planet' && S.currentPlanet?.id === data.id) {
    applyPlanetSSEUpdate(data);
    // Ball quantities (tick mining, load/unload) aren't carried in the SSE payload,
    // so refetch the hold inventory card/modal to keep counts live.
    refreshPlanetInventoryCardAndModal().catch(() => {});
  }
});

// Ship updates (notably energy regen, pushed by the tick) carry the fresh S.ship,
// so re-render the energy-gated biosphere/terraform controls. Without this they stay
// frozen until the player leaves and re-opens the planet tab.
onSSEEvent('ship', () => {
  if (S.route === 'planet' && S.currentPlanet) refreshBiospherePanel(S.currentPlanet);
});

export { applyPlanetSSEUpdate };
