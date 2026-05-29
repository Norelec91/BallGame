import {
  S, api, register, navigate, el, main, withScreen, withBtn, showTopAlert,
  loadShip, getShipInventory, renderItemList, safeFetch,
  shipVisuallyTraveling, shipEtaSecs, coords, shipDestLabel, shipDestName, esc, row, etaRow, ownerName,
  startEtaTimer, SHIP_SLOTS, SHIP_SLOT_LABELS, SHIP_SLOT_OPTIONS,
  SHIP_BATTERY_CAPACITY_PER_BONUS,
  wireInventoryItemMenus,
  getShipOrbitPlanet, onSSEEvent, rtsIcon, ballColorSwatch, ballColorEmoji,
  ballQty, ballEtaToAfford,
} from './app-core.js';


const _UPGRADE_BASE = 10_000;
const _UPGRADE_FACTOR = 1.5;
const _CRAFT_COST_PER_BONUS = 4_000;
const _SLOT_BALL_COLOR = { generator: 'yellow', battery: 'yellow', weapon: 'orange', shields: 'orange', sensors: 'orange', cloaking: 'orange', engine: 'blue', terraform: 'green' };
const _REPAIR_COST_PER_HP = 5;
const _SHIP_GENERATOR_ENERGY_PER_BONUS = 10;
const _MODULE_ENERGY_PER_BONUS = 1;

function _fmt(n) { return n.toLocaleString(); }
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

function _shipUpgradeCost(level) { return Math.round(_UPGRADE_BASE * Math.pow(_UPGRADE_FACTOR, level - 1)); }

// ── Screen: Ship ──────────────────────────────────────────────────────────────

let _vitalsTimer = null;

function _stopVitalsTimer() {
  if (_vitalsTimer) { clearInterval(_vitalsTimer); _vitalsTimer = null; }
}

function startVitalsTimer(s) {
  _stopVitalsTimer();
  if (!s) return;

  const combat = shipCombatDiagnostics(s);
  const traveling = shipVisuallyTraveling(s);
  const engineConsumption = traveling ? (s.engine?.bonus || 0) * _MODULE_ENERGY_PER_BONUS : 0;
  const netEnergyPerSec = combat.generatorProduction - combat.totalConsumption - engineConsumption;
  const hpRegenPerSec = s.hp < s.hull ? (s.level || 1) / 60 : 0;
  const energyMax = Math.max(0, (s.battery?.bonus || 0) * SHIP_BATTERY_CAPACITY_PER_BONUS);

  const t0 = Date.now();
  const e0 = Number(s.energy || 0);
  const h0 = Number(s.hp || 0);

  _vitalsTimer = setInterval(() => {
    const hullCountEl = el('vitals-hull-count');
    if (!hullCountEl) { _stopVitalsTimer(); return; }

    const elapsed = (Date.now() - t0) / 1000;

    if (energyMax > 0) {
      const energy = Math.max(0, Math.min(energyMax, e0 + netEnergyPerSec * elapsed));
      const energyPct = Math.round((energy / energyMax) * 100);
      const energyCountEl  = el('vitals-energy-count');
      const energyMeterEl  = el('vitals-energy-meter');
      if (energyCountEl)  energyCountEl.textContent  = `${Math.round(energy)} / ${energyMax}`;
      if (energyMeterEl)  energyMeterEl.style.width  = `${energyPct}%`;
    }

    if (hpRegenPerSec > 0) {
      const hp = Math.min(s.hull, h0 + hpRegenPerSec * elapsed);
      const hpPct = Math.round((hp / s.hull) * 100);
      const hullMeterEl  = el('vitals-hull-meter');
      hullCountEl.textContent = `${Math.round(hp)} / ${s.hull}`;
      if (hullMeterEl)  hullMeterEl.style.width  = `${hpPct}%`;
    }
  }, 2000);
}

function shipVitalsDiagnostics(s, holdUsed) {
  const hpPct      = Math.round((s.hp / (s.hull || 1)) * 100);
  const hullTone   = hpPct < 30 ? 'blocking' : hpPct < 70 ? 'limiting' : 'ready';

  const energyMax    = Math.max(0, (s.battery?.bonus || 0) * SHIP_BATTERY_CAPACITY_PER_BONUS);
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
  if (resources) parts.push(`${resources.toLocaleString()} resources`);
  if (modules) parts.push(`${modules.toLocaleString()} modules`);
  if (consumables) parts.push(`${consumables.toLocaleString()} consumables`);
  if (other) parts.push(`${other.toLocaleString()} other`);
  return { total, label: parts.length ? parts.slice(0, 3).join(' · ') : 'Hold empty' };
}

function shipCombatDiagnostics(s) {
  const generatorProduction = (s.generator?.bonus || 0) * _SHIP_GENERATOR_ENERGY_PER_BONUS;
  const totalConsumption    = ((s.sensors?.bonus || 0) + (s.cloaking?.bonus || 0) + (s.terraform?.bonus || 0)) * _MODULE_ENERGY_PER_BONUS;
  const powered      = (s.energy || 0) > 0 || generatorProduction >= totalConsumption;
  const effectiveAtk = powered ? (s.weapon?.bonus  || 0) : 0;
  const effectiveDef = powered ? (s.shields?.bonus || 0) : 0;
  return { powered, effectiveAtk, effectiveDef, generatorProduction, totalConsumption };
}

register('ship', async () => {
  await withScreen(async () => {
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
    const ballsByColor = { red: shipBalls, yellow: ballQty(holdItems, 'yellow'), orange: ballQty(holdItems, 'orange'), blue: ballQty(holdItems, 'blue'), green: ballQty(holdItems, 'green'), purple: ballQty(holdItems, 'purple') };
    const capital = S.planets.find(p => p.is_capital && p.owner_id === S.player?.id)
                 || S.planets.find(p => p.owner_id === S.player?.id);
    const prodRate = capital ? (Number(capital.stability || 0) + 1) : 1;
    S.shipBalls = shipBalls;
    S.shipBallsByColor = ballsByColor;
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
        ${renderShipModules(s, ballsByColor, prodRate)}
      </div>


    `;

    S.shipOrbitPlanetId = orbitPlanet?.id ?? null;
    wireShipActions(orbitPlanet);
    startVitalsTimer(S.ship);
    initShipHeaderRename(s);
    if (traveling) startEtaTimer(s.final_arrival_epoch_seconds || s.arrival_epoch_seconds);
  });
});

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
    modulesEl.innerHTML = `<div class="card-title secondary-title">INSTALLED MODULES</div>${renderShipModules(s, S.shipBallsByColor ?? {}, S.prodRate ?? 1)}`;
    wireModuleButtons(modulesEl);
  }
}

async function applyShipActionUpdate() {
  const holdItems = await getShipInventory(S.ship.id);
  const holdUsed = holdItems.reduce((total, item) => total + (item.quantity || 0), 0);
  S.shipHoldUsed = holdUsed;
  S.shipHoldSummary = summarizeShipHoldItems(holdItems);
  applyShipSSEUpdate();
  const holdEl = el('ship-hold-items');
  if (holdEl && el('ship-hold-modal')?.classList.contains('open')) {
    holdEl.innerHTML = renderItemList(holdItems, 'ship', S.shipOrbitPlanetId);
    wireShipInventoryMenus(holdEl);
  }
}

function renderShipCommand(s, holdUsed, orbitPlanet) {
  const traveling = shipVisuallyTraveling(s);
  const etaSecs = traveling ? shipEtaSecs(s) : 0;
  const destLabel = shipDestName(s) || 'Selected destination';
  return `
    <div class="row">
      <span class="entity-name"><span id="ship-name-label">${esc(s.name)}</span><button id="ship-rename-pencil" class="btn btn-ghost btn-icon icon-button" title="Rename">${rtsIcon('edit')}</button></span>
      <span class="chip chip-accent level-chip">Level ${s.level}</span>
    </div>
    ${row('Owner', S.player.username)}
    ${traveling ? `
      ${row('Destination', destLabel)}
      ${etaRow(etaSecs)}
    ` : ''}
  `;
}

function renderPrimarySystems(s, shipBalls = 0, prodRate = 1) {
  const holdUsed = S.shipHoldUsed ?? 0;
  return `
    ${renderShipVitals(s, holdUsed, shipBalls, prodRate)}
    <button class="btn btn-ghost btn-full" id="ship-upgrade">${rtsIcon('load')} Upgrade ${_costOnly(_shipUpgradeCost(s.level))}</button>
  `;
}

function renderShipVitals(s, holdUsed, shipBalls = 0, prodRate = 1) {
  const v = shipVitalsDiagnostics(s, holdUsed);
  const repairCost = (s.hull - s.hp) * _REPAIR_COST_PER_HP;
  const repairBtn = s.hp < s.hull
    ? `<button class="btn btn-ghost btn-sm bio-add-btn" id="ship-repair" style="margin-top:6px">${rtsIcon('repair')} Repair ${_costEta(repairCost, shipBalls, prodRate)}</button>`
    : '';
  return `
    <div class="vitals-steps">
      <div class="vitals-step is-${v.hullTone}">
        <div class="bio-health-top"><span>${rtsIcon('ship')} Hull</span></div>
        <div class="bio-health-count" id="vitals-hull-count">${s.hp} / ${s.hull}</div>
        <div class="bio-health-meter"><span id="vitals-hull-meter" style="width:${v.hpPct}%"></span></div>
        ${repairBtn}
      </div>
      <div class="vitals-step is-${v.energyTone}">
        <div class="bio-health-top"><span>${rtsIcon('battery')} Energy</span></div>
        <div class="bio-health-count" id="vitals-energy-count">${s.energy || 0} / ${v.energyMax}</div>
        <div class="bio-health-meter"><span id="vitals-energy-meter" style="width:${v.energyPct}%"></span></div>
      </div>
      <button type="button" class="vitals-step vitals-hold-card is-${v.holdTone}" id="ship-hold-card" aria-haspopup="dialog" aria-label="Manage cargo hold">
        <div class="hold-card-shell">
          <div class="hold-card-main">
            <div class="bio-health-top"><span>${rtsIcon('load')} Cargo Hold</span></div>
            <div class="bio-health-count">${holdUsed} / ${s.hold} units</div>
            <div class="bio-health-meter"><span style="width:${v.holdPct}%"></span></div>
          </div>
        </div>
      </button>
    </div>`;
}

function renderShipModules(s, ballsByColor = {}, prodRate = 1) {
  const combat = shipCombatDiagnostics(s);
  const poweredChip = combat.powered
    ? `<span class="chip chip-powered" style="font-size:8px;padding:1px 6px">YES</span>`
    : `<span class="chip chip-offline" style="font-size:8px;padding:1px 6px">NO</span>`;
  const combatSummary = `
    <div class="combat-summary">
      <div><span>Attack</span><strong>${combat.effectiveAtk}</strong></div>
      <div><span>Defense</span><strong>${combat.effectiveDef}</strong></div>
      <div><span>Powered</span><strong>${poweredChip}</strong></div>
    </div>`;
  const modules = [
    ['Generator',  'generator', s.generator],
    ['Battery',    'battery',   s.battery],
    ['Engine',     'engine',    s.engine],
    ['Terraformer','terraform', s.terraform],
    ['Weapon',     'weapon',    s.weapon],
    ['Shields',    'shields',   s.shields],
    ['Sensors',    'sensors',   s.sensors],
    ['Cloaking',   'cloaking',  s.cloaking],
  ];
  return combatSummary + `<div class="module-grid">${modules.map(([label, slot, item]) => moduleRow(label, slot, item, ballsByColor, prodRate, s, combat)).join('')}</div>`;
}


function moduleStatusChip(slot, item, s, combat) {
  if (!item) return '';
  const { powered } = combat;

  const active = slot === 'generator' || slot === 'battery' || powered;
  const label = active ? 'ONLINE' : 'OFFLINE';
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


function moduleRow(label, slot, item, ballsByColor = {}, prodRate = 1, s = null, combat = null) {
  const icon = moduleIcon(slot);
  const powerChip = (s && combat) ? moduleStatusChip(slot, item, s, combat) : '';
  const color = _SLOT_BALL_COLOR[slot] || 'red';
  const have = ballsByColor[color] ?? 0;
  if (!item) {
    return `<div class="module-card module-empty">
      <div class="module-head">
        <span class="module-title">${rtsIcon(icon)} <span class="module-slot">${label}</span></span>
      </div>
      <div class="module-name"><span>Not installed</span></div>
      <div class="module-actions">
        <button class="btn btn-ghost btn-sm module-upgrade" data-upmod="${slot}" title="Create / upgrade (${_fmt(_CRAFT_COST_PER_BONUS)})">Upgrade ${_costOnly(_CRAFT_COST_PER_BONUS, color)}</button>
      </div>
    </div>`;
  }
  return `<div class="module-card">
    <div class="module-head">
      <span class="module-title">${rtsIcon(icon)} <span class="module-slot">${label}</span></span>
      <span class="module-head-meta">${powerChip}<span class="chip chip-accent module-bonus">+${item.bonus}</span></span>
    </div>
    <div class="module-name"><span>${esc(moduleDisplayName(item))}</span></div>
    <div class="module-actions">
      <button class="btn btn-ghost btn-sm module-upgrade" data-upmod="${slot}" title="Upgrade (${_fmt(_CRAFT_COST_PER_BONUS)})">Upgrade ${_costOnly(_CRAFT_COST_PER_BONUS, color)}</button>
      <button class="btn btn-danger btn-sm btn-icon module-unequip" data-unequip="${item.id}" title="Unequip">${rtsIcon('close')}</button>
    </div>
  </div>`;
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
  const upgradeBtn = el('ship-upgrade');
  if (upgradeBtn) {
    upgradeBtn.onclick = () => shipAction('POST', `/ships/${S.ship.id}/upgrade`, null,
      r => `Ship upgraded to level ${r.level}`);
  }

  const repairBtn = el('ship-repair');
  if (repairBtn) {
    repairBtn.onclick = () => shipAction('POST', `/ships/${S.ship.id}/repair`, null,
      r => `Ship repaired — HP ${r.hp}/${r.hull}`);
  }

  const holdCard = el('ship-hold-card');
  if (holdCard) {
    holdCard.onclick = () => openShipHoldModal();
  }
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
      <div id="ship-hold-title" class="rts-modal-title">CARGO HOLD</div>
      <div id="ship-hold-items" class="rts-modal-body ship-hold-modal-body"></div>
      <div id="ship-hold-compose" class="rts-modal-compose">
        <div id="ship-hold-capacity" class="rts-modal-status" aria-live="polite">Capacity —</div>
      </div>
      <button type="button" class="btn btn-ghost rts-modal-close ship-hold-close-control" id="ship-hold-close">CLOSE</button>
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

  document.removeEventListener('keydown', onShipHoldKeydown);
  document.addEventListener('keydown', onShipHoldKeydown);
}

function onShipHoldKeydown(ev) {
  if (ev.key === 'Escape' && el('ship-hold-modal')?.classList.contains('open')) {
    closeShipHoldModal();
  }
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

    if (capacityEl) {
      capacityEl.textContent = `Capacity ${holdUsed} / ${S.ship.hold || 0} units`;
    }
    if (itemsEl) {
      itemsEl.innerHTML = renderItemList(holdItems, 'ship', S.shipOrbitPlanetId);
      wireShipInventoryMenus(itemsEl);
    }

    const count = el('ship-hold-card')?.querySelector('.bio-health-count');
    if (count) count.textContent = `${holdUsed} / ${S.ship.hold || 0} units`;

    const pct = Math.min(100, Math.round((holdUsed / (S.ship.hold || 1)) * 100));
    const meter = el('ship-hold-card')?.querySelector('.bio-health-meter span');
    if (meter) meter.style.width = `${pct}%`;
  } catch (e) {
    if (itemsEl) itemsEl.innerHTML = `<div class="alert alert-err">${esc(e.message || 'Unable to load cargo manifest')}</div>`;
  }
}

function closeShipHoldModal() {
  const modal = el('ship-hold-modal');
  if (!modal) return;
  modal.classList.remove('open');
  modal.setAttribute('aria-hidden', 'true');
}


function wireModuleButtons(container) {
  container.querySelectorAll('[data-upmod]').forEach(b => {
    b.onclick = () => shipAction('POST', `/ships/${S.ship.id}/upgrade-module`, { slot: b.dataset.upmod },
      r => r.action === 'upgraded' ? `${r.name} upgraded to +${r.bonus}` : `${r.name} +${r.bonus} created`);
  });
  container.querySelectorAll('[data-unequip]').forEach(b => {
    b.onclick = () => shipAction('POST', `/ships/${S.ship.id}/equip`, { item_id: parseInt(b.dataset.unequip) },
      r => `${r.item_name} unequipped`);
  });
}

function wireEquipButtons(container) {
  container.querySelectorAll('[data-equip]').forEach(b => {
    b.onclick = () => shipAction('POST', `/ships/${S.ship.id}/equip`, { item_id: parseInt(b.dataset.equip) },
      r => r.action === 'replaced'
        ? `${r.item_name} equipped — ${r.replaced} returned to hold`
        : `${r.item_name} equipped`);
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
        showTopAlert('err', e.message);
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
        showTopAlert('ok', r.message || 'Item used');
      } catch (e) {
        showTopAlert('err', e.message);
      }
    },
  });
}


async function shipAction(method, path, body, messageFn) {
  try {
    const r = await api(method, path, body);
    await loadShip();
    await applyShipActionUpdate();
    const msg = messageFn ? messageFn(r) : 'Action completed';
    showTopAlert('ok', msg);
  } catch (e) {
    showTopAlert('err', e.message);
  }
}

onSSEEvent('ship', () => {
  if (S.route === 'ship') applyShipSSEUpdate();
});

onSSEEvent('foreign_ship', () => {});

export { applyShipSSEUpdate };
