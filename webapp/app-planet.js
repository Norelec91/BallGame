import {
  S, api, eta, coords, esc, ownerLabel, ownerName, row, etaRow, navigate, el,
  main, spinner, alert_, register, loadShip, shipAtPlanet, shipVisuallyTraveling,
  shipEtaSecs, shipDestLabel, startEtaTimer, refreshShipArrival,
  renderItemList, withBtn, withScreen, combatAlert, openAttackPreviewModal, openConquerPreviewModal,
  formatLoot, showTopAlert, capitalBadge, BIO_TYPE_LABELS,
  syncShipTravelAnimation, onSSEEvent, ballColorSwatch, rtsIcon,
  getShipInventory, getPlanetInventory, getDetectedShips, wireInventoryItemMenus,
  refreshMissionObjective, completePendingMissionAction,
  ballQty, BALL_COLORS,
} from './app-core.js';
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
const _BIO_ENERGY_COST = 100;
const _TERRAFORM_ENERGY_COST = 100;
const _BASE_BALL_PRODUCTION = 1;
const _BALLS_PER_STABILITY = 1;
const _BALL_CAPACITY_PER_STABILITY = 100_000;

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
  const capacity = _BALL_CAPACITY_PER_STABILITY * (Math.max(0, Number(p.stability || 0)) + 1);

  _planetBalls = balls;
  const nativeBalls0 = balls - (S.planetNonNativeBalls || 0);
  _nativePlanetBalls = nativeBalls0;
  const t0 = Date.now();

  _planetBallTimer = setInterval(() => {
    const elapsed = (Date.now() - t0) / 1000;
    const currentNative = Math.min(capacity, Math.floor(nativeBalls0 + production * elapsed));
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
      if (qtySpan) qtySpan.textContent = currentNative.toLocaleString();
      invRow.dataset.max = String(currentNative);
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
        </span>
        <span class="chip chip-accent level-chip" id="planet-level-chip">Level ${p.level}</span>
      </div>
      ${p.owner_id ? `
        <div class="row">
          <span class="label">Owner</span>
          <span class="value" style="display:flex;align-items:center;gap:8px">
            <button id="owner-profile-btn" class="btn btn-ghost owner-profile-btn planet-owner-name-link ${isOwner ? 'text-self' : ''}">${esc(ownerName(p) || 'Unknown')}</button>
          </span>
        </div>` : row('Owner', ownerLabel(p))}
      ${Array.isArray(planetItems) ? `
        <div class="planet-owner-stockpile">
          ${renderPlanetInventoryCard(p, planetItems, shipHere)}
        </div>` : ''}
    </div>`;
}

function planetStatLabel(label, iconName) {
  return `<span class="planet-stat-label">${rtsIcon(iconName, 'planet-stat-icon')}<span class="planet-stat-label-text">${esc(label)}</span></span>`;
}

function terraformStatRowV2(label, id, value, attribute, planet, showTerraform = true) {
  const numericValue = Math.max(0, Math.min(100, Number(value || 0)));
  return `
    <div class="bio-climate-control">
      <div class="bio-climate-control-head">
        <span>${planetStatLabel(label, attribute === 'atmosphere' ? 'atmo' : 'temp')}</span>
        <strong id="${id}">${numericValue}/100</strong>
      </div>
      <div class="bio-health-meter climate-value-meter"><span style="width:${numericValue}%"></span></div>
      ${showTerraform ? `<div class="terraform-preview-row" data-terraform-row="${attribute}">
        ${renderTerraformPreviewButton(planet, attribute, true)}
        ${renderTerraformPreviewButton(planet, attribute, false)}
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
    label: `L${target.level}: ${target.min}-${target.max}`,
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
    title: blocked ? blocked : `${verb} ${label}: ${oldValue} → ${newValue}. Cost: ${_TERRAFORM_ENERGY_COST} energy`,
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
      <span class="terraform-btn-change">${esc(preview.change)}</span>
      <span class="terraform-btn-energy">(${_TERRAFORM_ENERGY_COST} ${rtsIcon('battery')})</span>
    </button>`;
}

function refreshPlanetReadouts(p) {
  const levelEl = el('planet-level-chip');
  const atmoEl = el('planet-atmo-val');
  const tempEl = el('planet-temp-val');
  if (levelEl) levelEl.textContent = `Level ${p.level}`;
  if (atmoEl) atmoEl.textContent = `${p.atmosphere}/100`;
  if (tempEl) tempEl.textContent = `${p.temperature}/100`;

  ['atmosphere', 'temperature'].forEach(attribute => {
    const row = document.querySelector(`[data-terraform-row="${attribute}"]`);
    if (row) {
      row.innerHTML = `
        ${renderTerraformPreviewButton(p, attribute, true)}
        ${renderTerraformPreviewButton(p, attribute, false)}`;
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
  if (resources) parts.push(`${resources.toLocaleString()} resources`);
  if (modules) parts.push(`${modules.toLocaleString()} modules`);
  if (consumables) parts.push(`${consumables.toLocaleString()} consumables`);
  if (other) parts.push(`${other.toLocaleString()} other`);
  return { total, label: parts.length ? parts.slice(0, 3).join(' · ') : 'Storage empty' };
}

function renderPlanetInventoryCard(p, items = [], shipHere = false) {
  const summary = summarizePlanetInventory(items);
  const tone = summary.total > 0 ? 'ready' : 'limiting';
  S.planetInventorySummary = summary;
  S.planetInventoryItems = items;
  return `
    <button type="button" class="vitals-step vitals-hold-card planet-hold-card is-${tone}" id="planet-hold-card" aria-haspopup="dialog" aria-label="Manage deposit">
      <div class="hold-card-shell">
        <div class="hold-card-main">
          <div class="bio-health-top"><span>${rtsIcon('load')} Deposit</span></div>
          <div class="bio-health-count">${summary.total.toLocaleString()} units</div>
          <div class="bio-health-meter"><span style="width:${summary.total > 0 ? 100 : 0}%"></span></div>
        </div>
      </div>
    </button>`;
}

async function refreshPlanetInventoryCardAndModal() {
  if (!S.currentPlanet?.id) return [];
  const items = await getPlanetInventory(S.currentPlanet.id);
  const summary = summarizePlanetInventory(items);
  S.planetInventorySummary = summary;
  S.planetInventoryItems = items;

  const card = el('planet-hold-card');
  if (card) {
    const count = card.querySelector('.bio-health-count');
    if (count) count.textContent = `${summary.total.toLocaleString()} units`;
    const meter = card.querySelector('.bio-health-meter span');
    if (meter) meter.style.width = `${summary.total > 0 ? 100 : 0}%`;
    card.classList.toggle('is-ready', summary.total > 0);
    card.classList.toggle('is-limiting', summary.total <= 0);
  }

  const modal = el('planet-hold-modal');
  const itemsEl = el('planet-hold-items');
  if (modal?.classList.contains('open') && itemsEl) {
    itemsEl.innerHTML = renderItemList(items, 'planet', shipAtPlanet(S.ship, S.currentPlanet) ? S.currentPlanet.id : null);
    wireInventoryItemMenus(itemsEl);
  }

  const totalEl = el('planet-hold-total');
  if (totalEl) totalEl.textContent = `${summary.total.toLocaleString()} units`;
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
      <div id="planet-hold-title" class="rts-modal-title">DEPOSIT</div>
      <div id="planet-hold-items" class="rts-modal-body planet-hold-modal-body"></div>
      <div id="planet-hold-compose" class="rts-modal-compose">
        <div id="planet-hold-total" class="rts-modal-status" aria-live="polite">0 units</div>
      </div>
      <button type="button" class="btn btn-ghost rts-modal-close planet-hold-close-control" id="planet-hold-close">CLOSE</button>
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

  document.removeEventListener('keydown', onPlanetHoldKeydown);
  document.addEventListener('keydown', onPlanetHoldKeydown);
}

function onPlanetHoldKeydown(ev) {
  if (ev.key === 'Escape' && el('planet-hold-modal')?.classList.contains('open')) {
    closePlanetHoldModal();
  }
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
    if (totalEl) totalEl.textContent = `${summary.total.toLocaleString()} units`;
    if (itemsEl) {
      itemsEl.innerHTML = renderItemList(items, 'planet', shipAtPlanet(S.ship, S.currentPlanet) ? S.currentPlanet.id : null);
      wireInventoryItemMenus(itemsEl);
    }
  } catch (e) {
    if (itemsEl) itemsEl.innerHTML = `<div class="alert alert-err">${esc(e.message || 'Unable to load deposit')}</div>`;
  }
}

function closePlanetHoldModal() {
  const modal = el('planet-hold-modal');
  if (!modal) return;
  modal.classList.remove('open');
  modal.setAttribute('aria-hidden', 'true');
}

function wirePlanetInventoryCard() {
  const card = el('planet-hold-card');
  if (card) card.onclick = () => openPlanetHoldModal();
}

register('planet', async ({ planet } = {}) => {
  const p = planet || S.currentPlanet;
  if (!p) {
    const traveling = shipVisuallyTraveling(S.ship);
    if (traveling) {
      const label = shipDestLabel(S.ship);
      const etaSecs = shipEtaSecs(S.ship);
      main().innerHTML = `
        <div class="section">
          <div class="card-title secondary-title" style="margin-bottom:6px">SHIP IN TRANSIT</div>
          ${etaRow(etaSecs)}
        </div>`;
      if (etaSecs > 0) startEtaTimer(S.ship.final_arrival_epoch_seconds || S.ship.arrival_epoch_seconds);
      else {
        const orbitPlanet = await refreshShipArrival();
        if (S.route === 'planet') navigate('planet', { planet: orbitPlanet || S.currentPlanet });
      }
    } else {
      main().innerHTML = '<div class="section text-muted">NO PLANET SELECTED</div>';
    }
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
  let colonizeShipItems = [];
  try {
    const pd = await api('GET', `/planets/${p.id}`);
    S.currentPlanet = pd;
    planetItems = await getPlanetInventory(pd.id);
    if (shipHere) {
      const sd = S.ship ? await api('GET', `/ships/${S.ship.id}`) : null;
      if (sd) S.ship = syncShipTravelAnimation(sd);
      if (p.owner_id && !isOwner) {
        const shipItems = S.ship?.id ? await getShipInventory(S.ship.id) : [];
        renderEnemyPlanetDetail(pd, true, shipItems);
        return;
      }
      if (!pd.owner_id && S.ship?.id) {
        colonizeShipItems = await getShipInventory(S.ship.id);
      }
    }
  } catch (e) {
    main().innerHTML = alert_('err', 'Error: ' + e.message);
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
      <div class="card-title secondary-title">BIOSPHERE</div>
      <div id="biosphere-panel" class="planet-biosphere-block">
        ${renderBiosphereHealth(fp)}
      </div>
    </div>` : ''}

  `;

  _initPlanetCanvas(fp);
  buildPlanetMgmt(fp, fpIsOwner, colonizeShipItems);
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
  completePendingMissionAction();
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

function bioCount(p, step) {
  return Number(p[step.attr] || 0);
}

function bioLowerLabel(step) {
  return step.type === 'grass' ? 'grass' : step.label.toLowerCase();
}

function bioMissingVerb(step) {
  return step.type === 'grass' ? 'is' : 'are';
}

function currentBioLimit(p) {
  return calculatePlanetLevel(p.atmosphere, p.temperature);
}

function biosphereDiagnostics(p) {
  const level = currentBioLimit(p);
  const stability = Math.max(0, Number(p.stability || 0));
  const production = _BASE_BALL_PRODUCTION + (stability * _BALLS_PER_STABILITY);
  const missing = _BIO_CHAIN.find(step => bioCount(p, step) < 1);
  const weakest = _BIO_CHAIN.reduce((current, step) => {
    if (!current) return step;
    return bioCount(p, step) < bioCount(p, current) ? step : current;
  }, null);
  let tone = 'good';
  let diagnosis = 'Production online.';
  let reason = `Balls/sec: ${production}. Base production is 1 plus stability.`;
  let recommendation = 'Keep the biosphere balanced as climate level rises.';
  let bioType = null;

  if (level < 1) {
    tone = 'danger';
    diagnosis = 'Biosphere blocked: climate is outside the viable 9-89 range.';
    reason = `Balls/sec: ${production}. Base production continues; stability bonuses need viable climate.`;
    recommendation = 'Tune atmosphere and temperature into 9-89.';
  } else if (missing) {
    tone = 'danger';
    diagnosis = `Biosphere blocked: ${missing.label} ${bioMissingVerb(missing)} missing.`;
    reason = `Balls/sec: ${production}. Base production continues; stability is the weakest biosphere layer.`;
    recommendation = `Add ${bioLowerLabel(missing)} to raise stability.`;
    bioType = missing.type;
  } else if (stability < level && weakest) {
    tone = 'warn';
    diagnosis = `Production limited by ${weakest.label}: ${bioCount(p, weakest)}.`;
    reason = `Balls/sec: ${production}. Raise the weakest layer to improve output.`;
    recommendation = `Add ${bioLowerLabel(weakest)} to unlock more ball production.`;
    bioType = weakest.type;
  } else if (stability < 5) {
    const nextLevel = Math.min(5, level + 1);
    tone = 'good';
    diagnosis = `Production stable at Level ${stability}.`;
    reason = `Balls/sec: ${production}. Current biology fully matches planet level ${level}.`;
    recommendation = `Improve climate toward Level ${nextLevel}, then extend each biosphere layer.`;
  } else {
    diagnosis = 'Production maxed: the biosphere is fully stable.';
    reason = `Balls/sec: ${production}. No layer is currently limiting output.`;
    recommendation = 'Defend the planet and use production for expansion.';
  }

  return { level, stability, production, tone, diagnosis, reason, recommendation, bioType };
}



function renderClimateHealthStep(p, diagnostics) {
  return `
    <div class="bio-health-step bio-climate-step is-ready">
      <div class="bio-health-top">
        <span>Atmosphere</span>
      </div>
      ${terraformStatRowV2('Atmosphere', 'planet-atmo-val', p.atmosphere, 'atmosphere', p, true)}
    </div>
    <div class="bio-health-step bio-climate-step is-ready">
      <div class="bio-health-top">
        <span>Temperature</span>
      </div>
      ${terraformStatRowV2('Temperature', 'planet-temp-val', p.temperature, 'temperature', p, true)}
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
    else if (Number(S.ship.energy || 0) < _BIO_ENERGY_COST) disabledReason = 'Need energy';
  }

  const disabled = !!disabledReason;
  return {
    hidden: disabled || !recommended,
    disabled,
    recommended,
    label: `Add ${speciesLabel}`,
    metaHtml: `(${_BIO_ENERGY_COST} ${rtsIcon('battery')})`,
    title: `Add ${speciesLabel} for ${_BIO_ENERGY_COST} energy`,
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
  const fill = diagnostics.level > 0 ? Math.min(100, Math.round((count / target) * 100)) : 0;
  const recommendedClass = step.type === diagnostics.bioType ? ' is-recommended' : '';
  return `
    <div class="bio-health-step is-${tone}${recommendedClass}">
      <div class="bio-health-top">
        <span>${planetStatLabel(step.label, ({ grass: 'grass', plant: 'plant', tree: 'tree', herbivore: 'herbivore', carnivore: 'carnivore' }[step.type] || 'bio'))}</span>
      </div>
      <div class="bio-health-count">${count}/${target}</div>
      <div class="bio-health-meter"><span style="width:${fill}%"></span></div>
      ${renderBioActionButton(p, step, diagnostics)}
    </div>`;
}

function renderBiosphereHealth(p) {
  const diagnostics = biosphereDiagnostics(p);
  return `
    <div id="biosphere-health" class="biosphere-health">
      <div class="bio-output-grid">
        <div><span>Stability</span><strong>${diagnostics.stability}/5</strong></div>
        <div><span>Balls/sec</span><strong>${diagnostics.production}</strong></div>
        <div><span>Output</span><strong>${renderBallOutput(p.ball_color)}</strong></div>
      </div>
      <div class="bio-health-steps biosphere-card-grid">
        ${renderClimateHealthStep(p, diagnostics)}
        ${_BIO_CHAIN.map(step => renderBioHealthStep(p, step, diagnostics)).join('')}
      </div>
    </div>`;
}

function buildPlanetMgmt(p, isOwner, shipItems = []) {
  const box = el('planet-mgmt');
  if (!box) return;
  let html = '';

  if (isOwner) {
  } else if (!p.owner_id) {
    const _COLONIZE_COST = 2000;
    const costLabel = `<span class="action-cost">(${_COLONIZE_COST.toLocaleString()} ${ballColorSwatch('red', 'cost-ball')})</span>`;
    html += `
      <div class="section">
        <div class="card-title secondary-title">COLONIZE</div>
        <div class="form-group" style="margin-bottom:8px">
          <label>Planet name</label>
          <input type="text" id="colonize-name">
        </div>
        <button class="btn btn-primary btn-full" id="colonize-btn">Colonize ${costLabel}</button>
      </div>`;
  }

  box.innerHTML = html;

  wireTerraformButtons(p);
  wireBioButtons(p);
  const colBtn = el('colonize-btn');
  if (colBtn) colBtn.onclick = () => doColonize(p);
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
        showTopAlert('err', e.message);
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
    if (window.updatePlanetViewer) {
      window.updatePlanetViewer({
        atmosphere: p.atmosphere, temperature: p.temperature,
        grass: p.grass || 0, plants: p.plants || 0, trees: p.trees || 0,
      });
    }
    if (S.ship?.id) await loadShip();
    await refreshMissionObjective().catch(() => {});
    showTopAlert('ok', `${BIO_TYPE_LABELS[bio_type] ?? bio_type} added`);
  } catch (e) {
    showTopAlert('err', e.message);
  }
}

async function doColonize(p) {
  const name = el('colonize-name').value.trim();
  if (!name || !S.ship) return;
  try {
    await api('POST', `/planets/${p.id}/colonize`, { ship_id: S.ship.id, name });
    await loadShip();
    await refreshMissionObjective().catch(() => {});
    await refreshAndNavigateToPlanet(p.id);
    showTopAlert('ok', 'Planet colonized');
  } catch (e) {
    showTopAlert('err', e.message);
  }
}




async function doTerraform(p, attribute, increase) {
  try {
    const r = await api('POST', `/planets/${p.id}/terraform`, {
      ship_id: S.ship.id, attribute, increase, steps: 1,
    });
    const msg = `${attribute === 'atmosphere' ? 'Atmosphere' : 'Temperature'} → ${r.new_value} | Level ${r.old_level}→${r.new_level}`;

    // Fetch fresh planet data so vegetation clamped by the server is reflected
    const fresh = await api('GET', `/planets/${p.id}`);
    Object.assign(p, fresh);
    if (S.currentPlanet) Object.assign(S.currentPlanet, fresh);

    refreshBiospherePanel(fresh);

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
    showTopAlert('ok', msg);
  } catch (e) {
    showTopAlert('err', e.message);
  }
}


// ── Screen: Attack ship ─────────────────────────────────────────────────────
function registerCombatScreen(routeName, { title, emptyMsg, filterFn = null, cardSubFn, btnClass, btnStyle, btnLabel, apiSuffix, resultMsg, useStancePicker = false }) {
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
        const extraBody = useStancePicker ? { stance: S.ship.stance || 'neutral' } : {};
        openAttackPreviewModal(targetShip, async confirmBtn => {
          await withBtn(confirmBtn || btn, async () => {
            const r = await api('POST', `/ships/${S.ship.id}/${apiSuffix}`, { target_ship_id: targetShipId, ...extraBody });
            combatAlert(r, resultMsg(r));
            await loadShip();
          });
        });
      }, { signal: S.screenAbort.signal });
    });
  });
}

registerCombatScreen('attack-ship', {
  title: `${rtsIcon('attack')} Attack ship`,
  emptyMsg: 'No enemy ships in orbit.',
  cardSubFn: s => `HP: ${s.hp}/${s.hull} · Owner: ${esc(ownerName(s) || '?')}`,
  btnClass: 'btn-danger',
  btnStyle: null,
  btnLabel: `${rtsIcon('attack')} Attack`,
  apiSuffix: 'attack-ship',
  resultMsg: r => r.attacker_wins
    ? `Victory. Rounds: ${r.fight_rounds}, damage dealt: ${r.dmg_to_target}`
    : `Defeat. Rounds: ${r.fight_rounds}, damage taken: ${r.dmg_to_attacker}`,
  useStancePicker: true,
});


// ── Screen: Empty space ────────────────────────────────────────────────────────
function renderEmptySpace(planet) {
  const traveling = shipVisuallyTraveling(S.ship);
  const etaSecs = traveling ? shipEtaSecs(S.ship) : 0;
  const orbitPlanet = S.ship && !traveling ? S.planets.find(p => p.x === S.ship.x && p.y === S.ship.y && p.z === S.ship.z) : null;

  main().innerHTML = `
    <div class="section">
      <div class="card-title secondary-title" style="margin-bottom:6px">EMPTY SPACE</div>
      ${S.ship ? `
        ${row('HP', `${S.ship.hp}/${S.ship.hull}`)}
        ${traveling ? `${etaRow(etaSecs)}` : ''}
      ` : '<div class="text-muted">No ship registered.</div>'}
    </div>
    ${planet ? `
    <div class="section">
      <div class="card-title secondary-title" style="margin-bottom:6px">NEARBY PLANET</div>
      <div class="row"><span class="label">${esc(planet.name)}</span><span class="chip">Level ${planet.level}</span></div>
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
    </div>` : ''}
    <div class="section">
      <div class="card-title secondary-title">BIOSPHERE</div>
      <div id="biosphere-panel" class="planet-biosphere-block">${renderBiosphereHealth(p)}</div>
    </div>
  `;
  _initPlanetCanvas(p);
  if (canAct) {
    const conquerBtn = el('conquer-btn');
    if (conquerBtn && !p.is_capital) conquerBtn.onclick = () => doConquer(p);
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
      showTopAlert('err', r?.message || 'Conquest failed');
    } else {
      await refreshMissionObjective().catch(() => {});
      await refreshAndNavigateToPlanet(p.id);
      showTopAlert('ok', r?.message || 'Planet conquered');
    }
  });
}

onSSEEvent('planet', (data) => {
  if (S.route === 'planet' && S.currentPlanet?.id === data.id) applyPlanetSSEUpdate(data);
});

export { applyPlanetSSEUpdate };
