import {
  S, api, errorMessage, register, el, main, withScreen, withBtn, showTopAlert, alert_,
  loadShip, getShipInventory, getReconShip, getPlanetInventory, renderItemList,
  shipVisuallyTraveling, shipAtPlanet, shipEtaSecs, shipDestName, esc, row, etaRow,
  startEtaTimer,
  GAME,
  wireInventoryItemMenus,
  getShipOrbitPlanet, navigate, onSSEEvent, updateTopbarShipStats, rtsIcon, ballColorSwatch,
  ballQty, ballEtaToAfford,
  openAttackPreviewModal, openAttackResultModal, stanceButtonHtml, wireStanceButton,
  refreshMissionObjective,
  fmtNumber,
  onboardingIsComplete,
} from './app-core.js';


function _fmt(n) { return fmtNumber(n); }
function _cost(n, color = 'red') { return `<span class="action-cost">(${_fmt(n)} ${ballColorSwatch(color, 'cost-ball')})</span>`; }
function _costEta(n, have, rate, color = 'red') {
  const eta = ballEtaToAfford(n, have, rate);
  return eta
    ? `<span class="action-cost">(${_fmt(n)} ${ballColorSwatch(color, 'cost-ball')} <span class="cost-eta">· ${eta}</span>)</span>`
    : `<span class="action-cost">(${_fmt(n)} ${ballColorSwatch(color, 'cost-ball')})</span>`;
}

function _costOnly(n, color = 'red') {
  return `<span class="action-cost">(${_fmt(n)} ${ballColorSwatch(color, 'cost-ball')})</span>`;
}

// Cargo-paid actions (upgrade, repair) draw from the hold. When the hold can't cover
// the cost, show "Load" in place of the figure: the real next step is to load balls,
// not to wait (production accrues on the planet, not in the hold).
function _costOrLoad(n, have, color = 'red') {
  if ((have ?? 0) >= n) return _costOnly(n, color);
  const deficit = n - (have ?? 0);
  return `<span class="action-cost cost-load">(LOAD ${_fmt(deficit)} ${ballColorSwatch(color, 'cost-ball')})</span>`;
}

// ── Screen: Ship ──────────────────────────────────────────────────────────────

let _vitalsTimer = null;
let _energyWaitRefreshQueued = false;
// Set while viewing another player's ship read-only (recon). Owner-only controls and the
// live SSE re-render are suppressed so the foreign ship isn't overwritten with our own.
let _inspectShip = null;

function _stopVitalsTimer() {
  if (_vitalsTimer) { clearInterval(_vitalsTimer); _vitalsTimer = null; }
}

function startVitalsTimer(s) {
  _stopVitalsTimer();
  if (!s) return;

  const moving = shipVisuallyTraveling(s) && !s.paused_epoch_seconds;
  const consumption = moving ? (s.energy_consumption_moving ?? 0) : (s.energy_consumption_idle ?? 0);
  const netEnergyPerSec = (s.generator_production ?? 0) - consumption;
  const energyMax = Math.max(0, s.battery_capacity ?? 0);

  const t0 = Date.now();
  const e0 = Number(s.energy || 0);

  _vitalsTimer = setInterval(() => {
    const hullCountEl = el('vitals-hull-count');
    if (!hullCountEl) { _stopVitalsTimer(); return; }

    const elapsed = (Date.now() - t0) / 1000;

    if (energyMax > 0) {
      const energy = Math.max(0, Math.min(energyMax, e0 + netEnergyPerSec * elapsed));
      const energyPct = Math.round((energy / energyMax) * 100);
      const energyCountEl  = el('vitals-energy-count');
      const energyMeterEl  = el('vitals-energy-meter');
      if (energyCountEl)  energyCountEl.textContent  = `${fmtNumber(Math.round(energy))} / ${fmtNumber(energyMax)}`;
      if (energyMeterEl)  energyMeterEl.style.width  = `${energyPct}%`;
      if (S.ship?.id === s.id) { S.ship.energy = Math.round(energy); updateTopbarShipStats(); }
      if (S.missionObjective?.action === 'ship') {
        const requiredEnergy = Number(S.missionObjective.energyWait?.requiredEnergy || 0);
        if (requiredEnergy > 0 && energy >= requiredEnergy && !_energyWaitRefreshQueued) {
          _energyWaitRefreshQueued = true;
          refreshMissionObjective()
            .catch(e => console.warn('refreshMissionObjective:', e))
            .finally(() => { _energyWaitRefreshQueued = false; });
        }
      }
    }

  }, 2000);
}

function shipVitalsDiagnostics(s, holdUsed) {
  const hpPct      = Math.round((s.hp / (s.hull || 1)) * 100);
  const hullTone   = hpPct < 30 ? 'blocking' : hpPct < 70 ? 'limiting' : 'ready';

  const energyMax    = Math.max(0, s.battery_capacity ?? 0);
  const hasBattery   = !!s.battery;
  const energyPct    = hasBattery && energyMax > 0
    ? Math.min(100, Math.round(((s.energy || 0) / energyMax) * 100)) : 0;
  const energyTone   = !hasBattery ? 'waiting' : energyPct < 10 ? 'blocking' : energyPct < 40 ? 'limiting' : 'ready';

  const holdPct    = Math.min(100, Math.round((holdUsed / (s.hold || 1)) * 100));
  const holdTone   = holdPct > 90 ? 'blocking' : holdPct > 70 ? 'limiting' : 'ready';

  return { hpPct, hullTone, energyPct, hasBattery, energyMax, energyTone, holdPct, holdTone };
}


function summarizeShipHoldItems(items = []) {
  const total = items.reduce((sum, item) => sum + Number(item.quantity || 0), 0);
  let resources = 0;
  let modules = 0;
  let consumables = 0;
  let other = 0;

  items.forEach(item => {
    const qty = Number(item.quantity || 0);
    if (qty <= 0) return;
    const type = String(item.type || '').toLowerCase();
    const name = String(item.name || item.item_name || '').toLowerCase();
    if (type === 'module') modules += qty;
    else if (item.usable || type === 'consumable') consumables += qty;
    else if (type === 'resource' || type === 'ball' || name.includes('ball')) resources += qty;
    else other += qty;
  });

  const parts = [];
  if (resources) parts.push(`${fmtNumber(resources)} resources`);
  if (modules) parts.push(`${fmtNumber(modules)} modules`);
  if (consumables) parts.push(`${fmtNumber(consumables)} consumables`);
  if (other) parts.push(`${fmtNumber(other)} other`);
  return { total, label: parts.length ? parts.slice(0, 3).join(' · ') : 'Hold empty' };
}

async function refreshOrbitPlanetInventoryState() {
  const planetId = S.shipOrbitPlanetId;
  if (!planetId) {
    S.planetInventoryItems = [];
    S.planetInventorySummary = null;
    S.planetInventoryTransferReady = false;
    return [];
  }

  if (S.currentPlanet?.id !== planetId) {
    try {
      S.currentPlanet = await api('GET', `/planets/${planetId}`);
    } catch (_) {}
  }

  try {
    const items = await getPlanetInventory(planetId);
    S.planetInventoryItems = items;
    S.planetInventorySummary = {
      total: items.reduce((sum, item) => sum + Number(item.quantity || 0), 0),
    };
    S.planetInventoryTransferReady = true;
    return items;
  } catch (e) {
    S.planetInventoryItems = [];
    S.planetInventorySummary = null;
    S.planetInventoryTransferReady = false;
    console.warn('refreshOrbitPlanetInventoryState:', e);
    return [];
  }
}

function shipModuleDiagnostics(s) {
  // Effective values are computed by the server (game/economy.py) and shipped in
  // the payload, so the UI cannot drift from travel, power, scanning, or combat rules.
  return {
    powered: !!s.powered,
    effectiveAtk: s.effective_attack ?? 0,
    effectiveDef: s.effective_defense ?? 0,
    engineSpeed: s.engine_speed ?? 0,
    effectiveSensors: s.effective_sensors ?? 0,
    effectiveCloaking: s.effective_cloaking ?? 0,
    effectiveTerraform: s.effective_terraform ?? 0,
    batteryCapacity: s.battery_capacity ?? 0,
    generatorProduction: s.generator_production ?? 0,
    idleConsumption: s.energy_consumption_idle ?? 0,
    movingConsumption: s.energy_consumption_moving ?? 0,
  };
}

const MODULE_SLOT_ORDER = ['generator', 'battery', 'engine', 'terraform', 'weapon', 'shields', 'sensors', 'cloaking'];
const MODULE_SLOT_LABELS = {
  generator: 'Generator',
  battery: 'Battery',
  engine: 'Engine',
  terraform: 'Terraformer',
  weapon: 'Weapon',
  shields: 'Shields',
  sensors: 'Sensors',
  cloaking: 'Cloaking',
};

// Slots whose output can be boosted by a live overvolt toggle (matches game.economy
// OVERVOLTABLE_SLOTS: generator/battery are the power plant and cannot be overvolted).
const OVERVOLTABLE_SLOTS = new Set(['weapon', 'shields', 'sensors', 'cloaking', 'engine', 'terraform']);

register('ship', async (args) => {
  if (args?.inspect) {
    await renderInspectShip(args.inspect);
    return;
  }
  await withScreen(async () => {
    _inspectShip = null;
    await loadShip();

    if (!S.ship) {
      main().innerHTML = '<div class="section text-muted">NO SHIP FOUND</div>';
      return;
    }

    const holdItems = await getShipInventory(S.ship.id);
    const s = S.ship;
    const traveling = shipVisuallyTraveling(s);
    const holdUsed = holdItems.reduce((total, item) => total + (item.quantity || 0), 0);
    const holdSummary = summarizeShipHoldItems(holdItems);
    const orbitPlanet = await getShipOrbitPlanet(s);

    const shipBalls = ballQty(holdItems, 'red');
    const capital = S.planets.find(p => p.is_capital && p.owner_id === S.player?.id)
                 || S.planets.find(p => p.owner_id === S.player?.id);
    const prodRate = capital ? (Number(capital.stability || 0) + 1) : 1;
    S.shipBalls = shipBalls;
    S.prodRate = prodRate;
    S.shipHoldUsed = holdUsed;
    S.shipHoldSummary = holdSummary;

    main().innerHTML = `
      <div class="section" id="ship-command">
        ${renderShipCommand(s, holdUsed, orbitPlanet)}
        ${renderPrimarySystems(s, shipBalls, prodRate)}
      </div>

      <div class="section" id="ship-modules">
        <div class="card-title secondary-title">INSTALLED MODULES</div>
        ${renderShipModules(s)}
      </div>


    `;

    S.shipOrbitPlanetId = orbitPlanet?.id ?? null;
    wireShipActions(orbitPlanet);
    startVitalsTimer(S.ship);
    initShipHeaderRename(s);
    if (traveling) startEtaTimer(s.final_arrival_epoch_seconds || s.arrival_epoch_seconds);
  });
});

// Read-only inspection of another player's ship, reached by tapping it on the map. Reuses the
// owner ship-view renderers in read-only mode (no rename/upgrade/repair/unequip/cargo); only the
// module info modal stays interactive. inspect = { shipId, myShipId, ownerName, shipName, returnTo }.
async function renderInspectShip(inspect) {
  await withScreen(async () => {
    _inspectShip = null;
    let ship;
    try {
      ship = await getReconShip(inspect.myShipId, inspect.shipId);
    } catch (e) {
      main().innerHTML = `<div class="section">${alert_('err', errorMessage(e, 'This ship is no longer in sensor range.'))}</div>`;
      return;
    }
    _inspectShip = ship;
    const s = ship;
    const ownerName = ship.owner?.username || inspect.ownerName || inspect.shipName || 'Unknown';
    const opts = { readOnly: true, ownerName };

    main().innerHTML = `
      <div class="section" id="ship-command">
        ${renderShipCommand(s, 0, null, opts)}
        ${renderPrimarySystems(s, 0, 1, opts)}
      </div>

      <div class="section">
        <div class="card-title secondary-title">ATTACK</div>
        <button class="btn btn-danger btn-full" id="attack-btn" type="button">${rtsIcon('attack')} Attack</button>
        ${stanceButtonHtml('ship-stance-btn', 'ship-stance-label')}
      </div>

      <div class="section" id="ship-modules">
        <div class="card-title secondary-title">INSTALLED MODULES</div>
        ${renderShipModules(s, opts)}
      </div>
    `;

    const attackBtn = el('attack-btn');
    if (attackBtn) attackBtn.onclick = () => doInspectAttack(s, inspect.myShipId);
    wireStanceButton('ship-stance-btn', 'ship-stance-label');
    // Only the module info modal is interactive here; no unequip buttons are rendered in
    // read-only mode, so wireModuleButtons wires nothing destructive.
    const modulesEl = el('ship-modules');
    if (modulesEl) wireModuleButtons(modulesEl);
  });
}

// Attack the inspected enemy ship with the player's own ship. Mirrors doConquer in the
// enemy-planet view: preview, then POST attack-ship and show the combat result. The button
// stays ungated like Conquer — the server enforces same-node / not-traveling / has-weapon.
async function doInspectAttack(target, myShipId) {
  if (!myShipId) {
    showTopAlert('err', 'No ship available');
    return;
  }
  openAttackPreviewModal(target, async (confirmBtn) => {
    await withBtn(confirmBtn, async () => {
      const r = await api('POST', `/ships/${myShipId}/attack-ship`, {
        target_ship_id: target.id,
        stance: S.ship?.stance || 'defensive',
      });
      await loadShip();
      openAttackResultModal(r, target.name || 'target');
    });
  });
}

function applyShipSSEUpdate() {
  const s = S.ship;
  const commandEl = el('ship-command');
  const modulesEl = el('ship-modules');
  if (commandEl) {
    commandEl.innerHTML = renderShipCommand(s, S.shipHoldUsed ?? 0, null)
      + renderPrimarySystems(s, S.shipBalls ?? 0, S.prodRate ?? 1);
    initShipHeaderRename(s);
    wirePrimarySystems();
    startVitalsTimer(s);
  }
  if (modulesEl) {
    closeModuleBonusModal();
    modulesEl.innerHTML = `<div class="card-title secondary-title">INSTALLED MODULES</div>${renderShipModules(s)}`;
    wireModuleButtons(modulesEl);
  }
}

async function applyShipActionUpdate() {
  const holdItems = await getShipInventory(S.ship.id);
  const holdUsed = holdItems.reduce((total, item) => total + (item.quantity || 0), 0);
  S.shipHoldUsed = holdUsed;
  S.shipHoldSummary = summarizeShipHoldItems(holdItems);
  await refreshOrbitPlanetInventoryState();
  applyShipSSEUpdate();
  const holdEl = el('ship-hold-items');
  if (holdEl && el('ship-hold-modal')?.classList.contains('open')) {
    holdEl.innerHTML = renderItemList(holdItems, 'ship', S.shipOrbitPlanetId);
    wireShipInventoryMenus(holdEl);
  }
}

function renderShipCommand(s, holdUsed, orbitPlanet, opts = {}) {
  const readOnly = !!opts.readOnly;
  const traveling = shipVisuallyTraveling(s);
  const etaSecs = traveling ? shipEtaSecs(s) : 0;
  const destLabel = shipDestName(s) || 'Unclaimed planet';
  const nameCell = readOnly
    ? `<span class="entity-name ship-title-inline"><span class="ship-title-name">${esc(s.name)}</span></span>`
    : `<span class="entity-name ship-title-inline"><span class="ship-title-name"><span id="ship-name-label">${esc(s.name)}</span><button id="ship-rename-pencil" class="btn btn-ghost btn-icon icon-button" title="Rename">${rtsIcon('edit')}</button></span></span>`;
  return `
    <div class="row">
      ${nameCell}
      <span class="chip chip-accent">Level ${fmtNumber(s.level)}</span>
    </div>
    ${row('Owner', readOnly ? esc(opts.ownerName || 'Unknown') : S.player.username)}
    ${readOnly
      ? row('Status', traveling ? 'In transit' : 'Docked')
      : (traveling ? `${row('Destination', destLabel)}${etaRow(etaSecs)}` : '')}
  `;
}

function renderPrimarySystems(s, shipBalls = 0, prodRate = 1, opts = {}) {
  const readOnly = !!opts.readOnly;
  const holdUsed = S.shipHoldUsed ?? 0;
  // upgrade_cost is server-computed (null at max level); no button when maxed.
  const upgradeBtn = (!readOnly && s.upgrade_cost != null)
    ? `<button class="btn btn-ghost btn-full" id="ship-upgrade"${shipBalls < s.upgrade_cost ? ' data-needs-load="1"' : ''}>${rtsIcon('upgrade')} Upgrade ${_costOrLoad(s.upgrade_cost, shipBalls)}</button>`
    : '';
  const stanceBtn = readOnly ? '' : stanceButtonHtml('own-ship-stance-btn', 'own-ship-stance-label', 'margin-top:8px');
  return `
    ${renderShipVitals(s, holdUsed, shipBalls, prodRate, opts)}
    ${upgradeBtn}
    ${stanceBtn}
  `;
}

function renderShipVitals(s, holdUsed, shipBalls = 0, prodRate = 1, opts = {}) {
  const v = shipVitalsDiagnostics(s, holdUsed);
  if (opts.readOnly) {
    // Sensor-level intel: hull only. Energy and cargo are not revealed for foreign ships.
    return `
    <div class="vitals-steps">
      <div class="vitals-step is-${v.hullTone}">
        <div class="bio-health-top"><span>${rtsIcon('ship')} Hull</span></div>
        <div class="bio-health-count">${fmtNumber(s.hp)} / ${fmtNumber(s.hull)}</div>
        <div class="bio-health-meter"><span style="width:${v.hpPct}%"></span></div>
      </div>
    </div>`;
  }
  // Repairs are allowed anywhere now; away from one of your own colonies they
  // cost double (SHIP_REPAIR_AWAY_MULTIPLIER server-side). repair_cost from the
  // server is the at-colony quote, so double it here when parked elsewhere.
  const atOwnPlanet = S.planets?.some(p => p.owner_id === S.player?.id && shipAtPlanet(s, p));
  const repairCost = (s.repair_cost ?? 0) * (atOwnPlanet ? 1 : 2);
  const repairBtn = repairCost > 0
    ? `<button class="btn btn-ghost btn-sm repair-action-btn" id="ship-repair" style="margin-top:6px"${shipBalls < repairCost ? ' data-needs-load="1"' : ''}>${rtsIcon('repair')} ${_costOrLoad(repairCost, shipBalls)}</button>`
    : '';
  return `
    <div class="vitals-steps">
      <div class="vitals-step is-${v.hullTone}">
        <div class="bio-health-top"><span>${rtsIcon('ship')} Hull</span></div>
        <div class="bio-health-count" id="vitals-hull-count">${fmtNumber(s.hp)} / ${fmtNumber(s.hull)}</div>
        <div class="bio-health-meter"><span id="vitals-hull-meter" style="width:${v.hpPct}%"></span></div>
        ${repairBtn}
      </div>
      <div class="vitals-step is-${v.energyTone}" id="ship-energy-card">
        <div class="bio-health-top"><span>${rtsIcon('battery')} Energy</span></div>
        <div class="bio-health-count" id="vitals-energy-count">${fmtNumber(s.energy || 0)} / ${fmtNumber(v.energyMax)}</div>
        <div class="bio-health-meter"><span id="vitals-energy-meter" style="width:${v.energyPct}%"></span></div>
      </div>
      <button type="button" class="vitals-step vitals-hold-card is-${v.holdTone}" id="ship-hold-card" aria-haspopup="dialog" aria-label="Manage cargo hold">
        <div class="hold-card-shell">
          <div class="hold-card-main">
            <div class="bio-health-top"><span>${rtsIcon('load')} Cargo Hold</span></div>
            <div class="bio-health-count${holdUsed > s.hold ? ' hold-over' : ''}">${fmtNumber(holdUsed)} / ${fmtNumber(s.hold)} units</div>
            <div class="bio-health-meter"><span style="width:${v.holdPct}%"></span></div>
          </div>
        </div>
      </button>
    </div>`;
}

function renderShipModules(s, opts = {}) {
  const stats = shipModuleDiagnostics(s);
  const modules = MODULE_SLOT_ORDER.map(slot => [MODULE_SLOT_LABELS[slot], slot, s[slot]]);
  return `<div class="module-grid">${modules.map(([label, slot, item]) => moduleRow(label, slot, item, s, stats, opts)).join('')}</div>`;
}


function moduleStatusChip(slot, item, s, stats) {
  if (!item) return '';
  const { powered } = stats;

  const active = slot === 'generator' || slot === 'battery' || powered;
  const label = active ? 'POWERED' : 'UNPOWERED';
  const cls = active ? 'chip-powered' : 'chip-offline';

  return `<span class="chip ${cls}" title="${esc(label)}">${esc(label)}</span>`;
}

function moduleDisplayName(item) {
  const raw = String(item?.name || '');
  // Backend/item names can include the owner username in module labels, e.g.
  // "Basic Sensors (Norelec) 2". The ship module UI should show the module
  // identity only, not the owning player name. Keep the rest of the label intact.
  return raw.replace(/\s+\([^)]*\)(?=\s*(?:\d+\b|$))/g, '').trim();
}


function moduleRow(label, slot, item, s = null, stats = null, opts = {}) {
  const icon = moduleIcon(slot);
  const powerChip = (s && stats) ? moduleStatusChip(slot, item, s, stats) : '';
  if (!item) {
    return `<div class="module-card module-empty">
      <div class="module-head">
        <span class="module-title">${rtsIcon(icon)} <span class="module-slot">${label}</span></span>
      </div>
      <div class="module-name"><span>Not installed</span></div>
    </div>`;
  }
  const canOvervolt = !opts.readOnly && OVERVOLTABLE_SLOTS.has(slot);
  const isOvervolted = !!(s && s[`overvolt_${slot}`]);
  const ovStrain = Math.max(0, Number(GAME.OVERVOLT_STRAIN_PER_BONUS || 0) * Number(item.bonus || 0));
  const ovPct = Math.round(Number(GAME.OVERVOLT_OUTPUT_BONUS || 0) * 100);
  const ovChip = isOvervolted ? `<span class="chip chip-overvolt" title="Overvolted">OVERVOLTED</span>` : '';
  const overvoltBtn = canOvervolt
    ? `<button class="btn btn-sm btn-icon module-overvolt${isOvervolted ? ' is-on' : ''}" data-overvolt-slot="${esc(slot)}" aria-pressed="${isOvervolted}" title="Overvolt: +${ovPct}% output for +${fmtNumber(ovStrain)}/s energy">OV</button>`
    : '';
  const unequipBtn = opts.readOnly
    ? ''
    : `<button class="btn btn-danger btn-sm btn-icon module-unequip" data-unequip-slot="${slot}" title="Unequip">${rtsIcon('close')}</button>`;
  const badgeActions = overvoltBtn || unequipBtn
    ? `<span class="module-badge-actions">${overvoltBtn}${unequipBtn}</span>`
    : '';
  return `<div class="module-card module-card-compact" data-module-slot="${esc(slot)}" role="button" tabindex="0" aria-label="${esc(label)}" title="${esc(label)}">
    <div class="module-head">
      <span class="module-title">${rtsIcon(icon)} <span class="module-slot">${label}</span></span>
      ${badgeActions}
    </div>
    <div class="module-head-meta module-status-row">${ovChip}${powerChip}<span class="chip chip-accent module-bonus">+${fmtNumber(item.bonus)}</span></div>
    <div class="module-name"><span>${esc(moduleDisplayName(item))}</span></div>
  </div>`;
}

function modulePrimaryEffect(slot, stats) {
  return {
    generator: { label: 'Generation', value: `${fmtNumber(stats.generatorProduction)}/s` },
    battery: { label: 'Capacity', value: fmtNumber(stats.batteryCapacity) },
    engine: { label: 'Ship speed', value: fmtNumber(stats.engineSpeed) },
    terraform: { label: 'Terraform', value: fmtNumber(stats.effectiveTerraform) },
    weapon: { label: 'Attack', value: fmtNumber(stats.effectiveAtk) },
    shields: { label: 'Defense', value: fmtNumber(stats.effectiveDef) },
    sensors: { label: 'Sensors', value: fmtNumber(stats.effectiveSensors) },
    cloaking: { label: 'Cloak', value: fmtNumber(stats.effectiveCloaking) },
  }[slot] || { label: 'Output', value: '0' };
}

function moduleBonusRows(slot, item, stats) {
  const yellow = Math.max(0, Number(item.bonus_yellow || 0));
  const orange = Math.max(0, Number(item.bonus_orange || 0));
  const blue = Math.max(0, Number(item.bonus_blue || 0));
  const green = Math.max(0, Number(item.bonus_green || 0));
  const greenPct = Math.round(green * (GAME.MODULE_GREEN_MULTIPLIER_PER_BONUS || 0) * 100);
  const bluePct = Math.round(blue * (GAME.MODULE_BLUE_OVERCLOCK_PER_BONUS || 0) * 100);
  const rows = [
    { ...modulePrimaryEffect(slot, stats), tone: 'primary' },
    { labelHtml: `${ballColorSwatch('red', 'cost-ball')} Base`, value: `+${fmtNumber(item.bonus || 0)}` },
  ];

  if (yellow > 0) rows.push({ labelHtml: `${ballColorSwatch('yellow', 'cost-ball')} Efficiency`, value: `-${fmtNumber(yellow)} energy` });
  if (green > 0) rows.push({ labelHtml: `${ballColorSwatch('green', 'cost-ball')} Amplifier`, value: `+${fmtNumber(greenPct)}% output` });
  if (orange > 0) rows.push({ labelHtml: `${ballColorSwatch('orange', 'cost-ball')} Speed`, value: `+${fmtNumber(orange)} movement` });
  if (blue > 0) rows.push({ labelHtml: `${ballColorSwatch('blue', 'cost-ball')} Overclock`, value: `+${fmtNumber(bluePct)}% output, +${fmtNumber(blue)} strain` });
  if (item.exceptional) rows.push({ label: 'Quality', value: 'Exceptional' });

  return rows;
}

function moduleBonusRow(row) {
  return `<div class="attack-preview-stat"><span>${row.labelHtml || esc(row.label)}</span><strong>${esc(row.value)}</strong></div>`;
}

function renderModuleBonusModal(slot, item, stats) {
  return `
    <div class="attack-preview-panel">
      <div class="attack-preview-target">
        <div class="module-name"><span>${esc(moduleDisplayName(item))}</span></div>
      </div>
      ${moduleBonusRows(slot, item, stats).map(moduleBonusRow).join('')}
    </div>`;
}

function ensureModuleBonusModal() {
  let modal = el('module-bonus-modal');
  if (modal) return modal;

  modal = document.createElement('div');
  modal.id = 'module-bonus-modal';
  modal.className = 'rts-modal attack-preview-modal';
  modal.setAttribute('aria-hidden', 'true');
  modal.innerHTML = `
    <div class="rts-modal-box" role="dialog" aria-modal="true" aria-labelledby="module-bonus-title">
      <div class="rts-modal-header">
        <div id="module-bonus-title" class="rts-modal-title">
          <span class="rts-modal-title-text">MODULE</span>
        </div>
        <button type="button" class="btn btn-ghost btn-icon rts-modal-close" id="module-bonus-close" aria-label="Close">${rtsIcon('close')}</button>
      </div>
      <div id="module-bonus-body" class="rts-modal-body"></div>
    </div>
  `;
  document.body.appendChild(modal);
  return modal;
}

function openModuleBonusModal(slot) {
  // Module detail info is suppressed during the scripted onboarding to keep focus on the beats.
  if (!onboardingIsComplete()) return;
  const s = _inspectShip || S.ship;
  const item = s?.[slot];
  if (!s || !item) return;

  const stats = shipModuleDiagnostics(s);
  const modal = ensureModuleBonusModal();
  const titleEl = el('module-bonus-title')?.querySelector('.rts-modal-title-text');
  const bodyEl = el('module-bonus-body');
  const closeBtn = el('module-bonus-close');
  if (!bodyEl || !closeBtn) return;

  const label = MODULE_SLOT_LABELS[slot] || slot;
  if (titleEl) titleEl.textContent = label;
  bodyEl.innerHTML = renderModuleBonusModal(slot, item, stats);

  closeBtn.onclick = closeModuleBonusModal;
  modal.onclick = ev => {
    if (ev.target === modal) closeModuleBonusModal();
  };
  modal.classList.add('open');
  modal.setAttribute('aria-hidden', 'false');
}

function closeModuleBonusModal() {
  const modal = el('module-bonus-modal');
  if (!modal) return;
  modal.classList.remove('open');
  modal.setAttribute('aria-hidden', 'true');
  modal.onclick = null;
}

function moduleIcon(slot) {
  return {
    generator: 'generator',
    battery: 'battery',
    terraform: 'atmo',
    weapon: 'weapon',
    shields: 'shield',
    engine: 'engine',
    sensors: 'sensor',
    cloaking: 'cloak',
  }[slot] || 'gear';
}

function wirePrimarySystems() {
  wireStanceButton('own-ship-stance-btn', 'own-ship-stance-label');

  const upgradeBtn = el('ship-upgrade');
  if (upgradeBtn) {
    upgradeBtn.onclick = upgradeBtn.dataset.needsLoad
      ? () => goToLoadBalls()
      : () => shipAction('POST', `/ships/${S.ship.id}/upgrade`, null, r => `Ship upgraded to level ${fmtNumber(r.level)}`);
  }

  const repairBtn = el('ship-repair');
  if (repairBtn) {
    repairBtn.onclick = repairBtn.dataset.needsLoad
      ? () => goToLoadBalls()
      : () => shipAction('POST', `/ships/${S.ship.id}/repair`, null, r => `Ship repaired — HP ${fmtNumber(r.hp)}/${fmtNumber(r.hull)}`);
  }

  const holdCard = el('ship-hold-card');
  if (holdCard) {
    holdCard.onclick = () => openShipHoldModal();
  }
}

// Tappable "Load" affordance: an unaffordable cargo action sends the player to where
// they can load balls — the orbited planet, or the map if the ship is in flight.
async function goToLoadBalls() {
  const planet = await getShipOrbitPlanet(S.ship).catch(() => null);
  navigate(planet ? 'planet' : 'map', planet ? { planet } : undefined);
}

function wireShipActions(orbitPlanet) {
  S.onTransferComplete = applyShipActionUpdate;
  wirePrimarySystems();
  const modulesEl = el('ship-modules');
  if (modulesEl) wireModuleButtons(modulesEl);
  wireShipHoldModal();
}



function ensureShipHoldModal() {
  let modal = el('ship-hold-modal');
  if (modal) return modal;

  modal = document.createElement('div');
  modal.id = 'ship-hold-modal';
  modal.className = 'rts-modal hold-modal';
  modal.setAttribute('aria-hidden', 'true');
  modal.innerHTML = `
    <div id="ship-hold-box" class="rts-modal-box" role="dialog" aria-modal="true" aria-labelledby="ship-hold-title">
      <div class="rts-modal-header">
        <div id="ship-hold-title" class="rts-modal-title">
          <span class="rts-modal-title-text">CARGO HOLD</span>
        </div>
        <button type="button" class="btn btn-ghost btn-icon rts-modal-close ship-hold-close-control" id="ship-hold-close" aria-label="Close">${rtsIcon('close')}</button>
      </div>
      <div id="ship-hold-items" class="rts-modal-body ship-hold-modal-body"></div>
      <div id="ship-hold-compose" class="rts-modal-compose">
        <div id="ship-hold-capacity" class="rts-modal-status" aria-live="polite">Capacity —</div>
      </div>
    </div>
  `;
  document.body.appendChild(modal);
  wireShipHoldModal();
  return modal;
}

function wireShipHoldModal() {
  const modal = el('ship-hold-modal');
  if (!modal) return;

  const closeBtn = el('ship-hold-close');
  if (closeBtn) closeBtn.onclick = closeShipHoldModal;

  modal.onclick = (ev) => {
    if (ev.target === modal) closeShipHoldModal();
  };

}

async function openShipHoldModal() {
  if (!S.ship?.id) return;

  const modal = ensureShipHoldModal();
  const itemsEl = el('ship-hold-items');
  const capacityEl = el('ship-hold-capacity');

  modal.classList.add('open');
  modal.setAttribute('aria-hidden', 'false');

  if (itemsEl) itemsEl.innerHTML = '<div class="text-muted">Loading cargo manifest...</div>';

  try {
    const holdItems = await getShipInventory(S.ship.id);
    const holdUsed = holdItems.reduce((total, item) => total + (item.quantity || 0), 0);
    S.shipHoldUsed = holdUsed;
    S.shipHoldSummary = summarizeShipHoldItems(holdItems);
    await refreshOrbitPlanetInventoryState();

    if (capacityEl) {
      capacityEl.textContent = `Capacity ${fmtNumber(holdUsed)} / ${fmtNumber(S.ship.hold || 0)} units`;
      capacityEl.classList.toggle('hold-over', holdUsed > (S.ship.hold || 0));
    }
    if (itemsEl) {
      itemsEl.innerHTML = renderItemList(holdItems, 'ship', S.shipOrbitPlanetId);
      wireShipInventoryMenus(itemsEl);
    }

    const count = el('ship-hold-card')?.querySelector('.bio-health-count');
    if (count) {
      count.textContent = `${fmtNumber(holdUsed)} / ${fmtNumber(S.ship.hold || 0)} units`;
      count.classList.toggle('hold-over', holdUsed > (S.ship.hold || 0));
    }

    const pct = Math.min(100, Math.round((holdUsed / (S.ship.hold || 1)) * 100));
    const meter = el('ship-hold-card')?.querySelector('.bio-health-meter span');
    if (meter) meter.style.width = `${pct}%`;
  } catch (e) {
    if (itemsEl) itemsEl.innerHTML = `<div class="alert alert-err">${esc(errorMessage(e, 'Unable to load cargo manifest'))}</div>`;
  }
}

function closeShipHoldModal() {
  const modal = el('ship-hold-modal');
  if (!modal) return;
  modal.classList.remove('open');
  modal.setAttribute('aria-hidden', 'true');
}


function wireModuleButtons(container) {
  container.querySelectorAll('[data-module-slot]').forEach(card => {
    card.onclick = ev => {
      if (ev.target.closest('[data-unequip-slot]')) return;
      if (ev.target.closest('[data-overvolt-slot]')) return;
      openModuleBonusModal(card.dataset.moduleSlot);
    };
    card.onkeydown = ev => {
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      if (ev.target.closest('[data-unequip-slot]') || ev.target.closest('[data-overvolt-slot]')) return;
      ev.preventDefault();
      openModuleBonusModal(card.dataset.moduleSlot);
    };
  });

  container.querySelectorAll('[data-unequip-slot]').forEach(b => {
    b.onclick = ev => {
      ev.stopPropagation();
      closeModuleBonusModal();
      shipAction('POST', `/ships/${S.ship.id}/equip`, { slot: b.dataset.unequipSlot },
        r => `${r.item_name} unequipped`);
    };
  });

  container.querySelectorAll('[data-overvolt-slot]').forEach(b => {
    b.onclick = ev => {
      ev.stopPropagation();
      const slot = b.dataset.overvoltSlot;
      const turnOn = !(S.ship && S.ship[`overvolt_${slot}`]);
      shipAction('POST', `/ships/${S.ship.id}/overvolt`, { slot, on: turnOn },
        () => `${MODULE_SLOT_LABELS[slot]} overvolt ${turnOn ? 'engaged' : 'disengaged'}`);
    };
  });
}

function initShipHeaderRename(s) {
  const pencil = el('ship-rename-pencil');
  if (!pencil) return;
  pencil.onclick = () => {
    const label = el('ship-name-label');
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
      restored.id = 'ship-name-label';
      restored.textContent = currentName;
      editWrap.replaceWith(restored);
      restored.after(pencil);
    };

    const save = async () => {
      const name = input.value.trim();
      if (!name || name === currentName) { revert(); return; }
      try {
        await api('PUT', `/ships/${s.id}`, { name });
        const newLabel = document.createElement('span');
        newLabel.id = 'ship-name-label';
        newLabel.textContent = name;
        editWrap.replaceWith(newLabel);
        newLabel.after(pencil);
        s.name = name;
        if (S.ship) S.ship.name = name;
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

function wireUseButtons(container) {
  container.querySelectorAll('[data-use-item]').forEach(b => {
    b.onclick = () => withBtn(b, async () => {
      await api('POST', `/ships/${S.ship.id}/use-item`, { item_id: parseInt(b.dataset.useItem) });
    });
  });
}


function wireShipInventoryMenus(container) {
  wireInventoryItemMenus(container, {
    equip: itemId => shipAction('POST', `/ships/${S.ship.id}/equip`, { item_id: itemId },
      r => r.action === 'replaced'
        ? `${r.item_name} equipped - ${r.replaced} returned to hold`
        : `${r.item_name} equipped`),
    use: async itemId => {
      try {
        const r = await api('POST', `/ships/${S.ship.id}/use-item`, { item_id: itemId });
        await loadShip();
        await applyShipActionUpdate();
      } catch (e) {
        showTopAlert('err', errorMessage(e));
      }
    },
    destroy: async (instanceId, quantity) => {
      try {
        await api('POST', `/ships/${S.ship.id}/destroy-item`, { instance_id: instanceId, quantity });
        await loadShip();
        await applyShipActionUpdate();
      } catch (e) {
        showTopAlert('err', errorMessage(e));
      }
    },
  });
}


async function shipAction(method, path, body, messageFn) {
  try {
    await api(method, path, body);
    await loadShip();
    await applyShipActionUpdate();
  } catch (e) {
    showTopAlert('err', errorMessage(e));
  }
}

onSSEEvent('ship', (data) => {
  // Energy/arrival ticks fire a ship event roughly every 30s but never change the hold
  // (mining deposits to the planet, not the ship). The fresh ship snapshot is already
  // merged into S.ship, so a full refetch (hold + orbit-planet inventory) + re-render is
  // wasted on those — re-render in place with no network. Only do the heavy refresh when
  // the hold actually changed (combat loot; our own load/unload already refresh directly)
  // or while the cargo modal is open (it also shows the orbited planet's inventory). The
  // payload carries hold_used as the authoritative total; treat a missing field (older
  // server) as "unknown" and refetch to stay safe.
  if (S.route !== 'ship' || !S.ship?.id || _inspectShip) return;
  const holdUnknown = data?.hold_used == null;
  const holdChanged = !holdUnknown && data.hold_used !== (S.shipHoldUsed ?? 0);
  const holdModalOpen = el('ship-hold-modal')?.classList.contains('open');
  if (holdUnknown || holdChanged || holdModalOpen) applyShipActionUpdate().catch(() => {});
  else applyShipSSEUpdate();
});

onSSEEvent('foreign_ship', () => {});

export { applyShipSSEUpdate };
