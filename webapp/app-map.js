import {
  S, RT, api, errorMessage, eta, esc, ownerLabel, row, navigate, el, main, alert_,
  register, loadShip, shipAtNode, shipEtaSecs, shipVisuallyTraveling,
  shipVisuallyArrived, activeTravelAnim, travelAnimComplete, serverNowEpoch,
  clamp01, playerColor, noteOwnerColors, withBtn, showTopAlert, clearTopAlert, createTravelAnim,
  refreshShipHop, onSSEEvent, ballColorEmoji, rtsIcon,
  syncShipTravelAnimation,
  getDetectedShips, getVisibleShips,
  refreshMissionObjective,
  fmtNumber,
  onboardingIsComplete,
} from './app-core.js';
// Deterministic galaxy layout — shared leaf module (also used by the three.js scene/spike).
import { hash01 as _hash01, computeGraphLayout, computeLayoutBounds } from './galaxy-layout.js';
// Flag-gated three.js galaxy renderer (Step 5 cutover). Leaflet stays the default until parity.
import { createGalaxyScene } from './galaxy-scene.js';

// Neutral (unclaimed) planets render in white — the neutral "Gaia" color.
const GAIA_COLOR = '#ffffff';

// ── Map palette helpers ────────────────────────────────────────────────────
function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function hexAlpha(hex, alpha) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

function mapPalette() {
  return {
    bg:          cssVar('--bg'),
    accent:      cssVar('--accent'),
    accentDim:   cssVar('--accent-dim'),
    textBright:  cssVar('--text-bright'),
    textMuted:   cssVar('--text-muted'),
    border:      cssVar('--border'),
    warn:        cssVar('--warn'),
    mono:        cssVar('--mono') || "Consolas, 'Lucida Console', Monaco, monospace",
  };
}

function mapOnboardingNodeId() {
  const [kind, nodeId] = String(S.missionObjective?.action || '').split(':');
  return kind === 'map' && nodeId ? Number(nodeId) : null;
}

function mapOnboardingPlanet() {
  const nodeId = mapOnboardingNodeId();
  return nodeId ? S.planets.find(p => Number(p.node_id) === nodeId) : null;
}

function blocksOnboardingReturnToCapital(item) {
  const targetNodeId = mapOnboardingNodeId();
  const itemNodeId = item?.node_id ?? item?.id;
  return !!(
    targetNodeId &&
    item?.is_capital &&
    item.owner_id === S.player?.id &&
    shipVisuallyTraveling(S.ship) &&
    Number(S.ship.destination_node_id) === Number(targetNodeId) &&
    Number(itemNodeId) !== Number(targetNodeId)
  );
}

// Select a tapped ship marker. Wraps the ship in a selection object carrying its node id so the
// shared centering/redraw path (and updateMapInfo's ship branch) can reuse the planet/node flow.
function selectMapShip(ship, kind) {
  if (!ship) { selectMapItem(null); return; }
  closeMapSelectionPicker();
  selectMapItem({ __shipKind: kind, ship, node_id: ship.current_node_id ?? null });
}

function closeMapSelectionPicker() {
  const picker = el('map-selection-picker');
  if (!picker) return;
  picker.classList.add('is-hidden');
  picker.innerHTML = '';
}

function targetKeyForMapPicker(target) {
  if (!target) return '';
  if (target.type === 'ship') return `ship:${target.kind}:${target.ship?.id ?? target.ship?.name ?? 'own'}`;
  return `${target.type}:${target.item?.node_id ?? target.item?.id}`;
}

function uniqMapTargets(targets) {
  const seen = new Set();
  const out = [];
  for (const t of targets) {
    const key = targetKeyForMapPicker(t);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(t);
  }
  return out;
}

function findMapNodeById(nodeId) {
  if (nodeId == null) return null;
  return S.planets.find(p => Number(p.node_id) === Number(nodeId))
    || (S.otherNodes || []).find(n => Number(n.id) === Number(nodeId))
    || null;
}

function mapTargetLabel(target) {
  if (target.type === 'ship') {
    if (target.kind === 'own') return `${rtsIcon('ship')} ${esc(target.ship?.name || 'Your ship')}`;
    const identified = target.ship?.tier === 'intel' && target.ship?.name;
    return `${rtsIcon('ship')} ${identified ? esc(target.ship.name) : 'Unidentified contact'}`;
  }
  if (target.type === 'planet') return `${rtsIcon('planet')} ${esc(target.item?.name || 'Unclaimed planet')}`;
  return `${rtsIcon('space')} ${esc(target.item?.name || 'Space node')}`;
}

function mapTargetMeta(target) {
  if (target.type === 'ship') {
    if (target.kind === 'own') return 'YOUR SHIP';
    if (target.ship?.tier === 'intel' && target.ship?.owner_id != null) return 'SHIP';
    return 'CONTACT';
  }
  if (target.type === 'planet') {
    if (target.item?.owner_id === S.player?.id) return 'YOUR PLANET';
    return target.item?.owner_id ? 'PLANET' : 'UNCLAIMED';
  }
  return String(target.item?.type || 'NODE').toUpperCase();
}

function openMapSelectionPicker(mx, my, targets) {
  const picker = el('map-selection-picker');
  const canvas = el('map-leaflet');
  if (!picker || !canvas) return;
  const items = uniqMapTargets(targets);
  if (!items.length) { closeMapSelectionPicker(); return; }

  picker.innerHTML = `
    <div class="map-selection-picker-title">SELECT TARGET</div>
    <div class="map-selection-picker-list">
      ${items.map((target, i) => `
        <button class="map-selection-picker-row" type="button" role="menuitem" data-map-picker-index="${i}">
          <span class="map-selection-picker-name">${mapTargetLabel(target)}</span>
          <span class="map-selection-picker-meta">${esc(mapTargetMeta(target))}</span>
        </button>
      `).join('')}
    </div>
  `;
  picker.classList.remove('is-hidden');

  const pad = 8;
  const rect = canvas.getBoundingClientRect();
  const pickerRect = picker.getBoundingClientRect();
  const left = Math.max(pad, Math.min(mx + 10, rect.width - pickerRect.width - pad));
  const top = Math.max(pad, Math.min(my + 10, rect.height - pickerRect.height - pad));
  picker.style.left = `${left}px`;
  picker.style.top = `${top}px`;

  picker.querySelectorAll('[data-map-picker-index]').forEach(btn => {
    btn.onclick = e => {
      e.preventDefault();
      e.stopPropagation();
      const target = items[parseInt(btn.dataset.mapPickerIndex, 10)];
      closeMapSelectionPicker();
      if (!target) return;
      if (target.type === 'ship') selectMapShip(target.ship, target.kind);
      else selectMapItem(target.item);
    };
  });
}

function mapPickRadii() {
  const coarse = window.matchMedia?.('(pointer: coarse)').matches || window.innerWidth <= 640;
  return {
    planetDirect: coarse ? 12 : 10,
    planetPick: coarse ? 30 : 22,
    shipDirect: coarse ? 13 : 11,
    shipPick: coarse ? 30 : 22,
    clusterPick: coarse ? 34 : 26,
  };
}


function selectMapItem(item) {
  closeMapSelectionPicker();
  _map.selected = item || null;
  updateMapInfo(_map.selected);
  _map.dirty = true;   // the three.js render loop repaints on this
}

function updateMapOnboardingTarget() {
  const marker = el('map-onboarding-target');
  if (!marker) return;

  const planet = mapOnboardingPlanet();
  const nodeId = planet?.node_id ? Number(planet.node_id) : null;
  const selectedNodeId = _map.selected ? Number(_map.selected.node_id ?? _map.selected.id) : null;
  const travelingToTarget = nodeId && Number(S.ship?.destination_node_id) === nodeId && shipVisuallyTraveling(S.ship);

  const c = nodeId ? _map.nodeCoords[nodeId] : null;
  if (!planet || !_scene || !c || selectedNodeId === nodeId || travelingToTarget) {
    marker.hidden = true;
    marker.onclick = null;
    return;
  }

  const p = _scene.projectWorld(c.x, c.y);
  marker.hidden = false;
  marker.style.left = `${p.x}px`;
  marker.style.top = `${p.y}px`;
  marker.setAttribute('aria-label', `Select ${planet.name}`);
  marker.title = `Select ${planet.name}`;
  marker.onclick = e => {
    e.preventDefault();
    e.stopPropagation();
    selectMapItem(planet);
  };
}


function mapDestinationName(ship) {
  const nodeId = ship?.destination_node_id ?? ship?.next_hop_node_id;
  if (!nodeId) return '';
  const planet = S.planets.find(p => Number(p.node_id) === Number(nodeId));
  return planet?.name || `Node ${nodeId}`;
}

function updateMapEtaOverlay() {
  const box = el('map-eta-overlay');
  if (!box) return;

  const traveling = shipVisuallyTraveling(S.ship);
  if (!traveling) {
    box.hidden = true;
    box.innerHTML = '';
    _map.lastEtaText = '';
    return;
  }

  const etaText = S.ship.paused_epoch_seconds ? 'Stranded' : eta(Math.max(0, shipEtaSecs(S.ship)));
  const textKey = `${etaText}|${S.ship.paused_epoch_seconds ? 'paused' : 'traveling'}`;
  if (_map.lastEtaText === textKey && !box.hidden) return;

  _map.lastEtaText = textKey;
  box.hidden = false;
  box.innerHTML = `
    <div class="map-eta-kicker">${rtsIcon('ship')} ETA</div>
    <div class="map-eta-value">${esc(etaText)}</div>
  `;
}

// ── Screen: Map (three.js galaxy scene) ──────────────────────────────────────
let _scene = null, _sceneRaf = null;

function planetForNode(nodeId) {
  return S.planets.find(p => Number(p.node_id) === Number(nodeId)) || null;
}

// Tap routing for the three.js scene: ship → cluster → node, by the existing pick radii.
function handleScenePick(sx, sy) {
  const scene = _scene; if (!scene) return;
  const radii = mapPickRadii();
  let ship = null, sd = radii.shipPick ** 2;
  for (const h of scene.getShipHits()) { const d = (h.x - sx) ** 2 + (h.y - sy) ** 2; if (d < sd) { sd = d; ship = h; } }
  let node = null, nd = radii.planetPick ** 2;
  for (const ni of scene.nodeIndex) { if (!ni) continue; const p = scene.projectWorld(ni.x, ni.y); const d = (p.x - sx) ** 2 + (p.y - sy) ** 2; if (d < nd) { nd = d; node = ni; } }
  let cluster = null, cd = radii.clusterPick ** 2;
  for (const c of scene.getClusterHits()) { const d = (c.x - sx) ** 2 + (c.y - sy) ** 2; if (d < cd) { cd = d; cluster = c; } }

  if (cluster && !node && !ship) selectMapItem(planetForNode(cluster.node_id));
  else if (ship && (!node || sd <= nd)) selectMapShip(ship.ship, ship.kind);
  else if (node) selectMapItem(node.ref);
  else selectMapItem(null);
  scene.redraw();
}

// Zoom-into-planet "dive": open the planet detail when fully dived (reset when zoomed back out).
function handleSceneDive(planet, progress) {
  if (planet && progress >= 0.999 && !_map.dived) { _map.dived = true; navigate('planet', { planet }); }
  else if (progress < 0.5) _map.dived = false;
}

async function renderThreeMap() {
  main().innerHTML = `
    <div id="map-screen">
      <canvas id="map-starfield" class="map-starfield"></canvas>
      <canvas id="map-canvas" class="map-leaflet"></canvas>
      <div id="map-selection-picker" class="map-selection-picker is-hidden" role="menu" aria-label="Select map target"></div>
      <button id="map-onboarding-target" class="map-onboarding-target" type="button" hidden></button>
      <div id="map-eta-overlay" class="map-eta-overlay" hidden></div>
      <div class="map-tools">
        <button id="map-sensor-toggle" class="map-sensor-toggle" type="button" aria-expanded="false">
          <span class="map-sensor-label">${rtsIcon('sensor')} SENSOR</span>
          <span id="map-sensor-count" class="map-sensor-count">${fmtNumber(0)}</span>
        </button>
      </div>
      <div id="map-sensor-panel" class="map-sensor-panel section is-hidden">
        <div class="card-title secondary-title">SENSORS</div>
        <div id="map-sensor-list" class="map-sensor-list"><div class="empty-muted">SCANNING...</div></div>
      </div>
      <button id="map-recenter-btn" class="map-recenter-btn" type="button" title="Center on ship" aria-label="Center map on your ship">${rtsIcon('crosshair')}</button>
      <div id="map-panel" class="is-empty">
        <div id="map-panel-handle"></div>
        <div id="map-context" class="section">
          <div id="map-info"></div>
          <div id="map-actions"></div>
        </div>
      </div>
    </div>
  `;

  try {
    await Promise.all([reloadMapData(), loadShip()]);
  } catch (e) {
    main().innerHTML = alert_('err', errorMessage(e, 'Unable to load map.'));
    return;
  }

  _map.selected = null;
  _map.travelPath = [];
  _map.travelPathKey = null;
  _map.palette = mapPalette();
  _map.starfieldKey = null;

  if (_scene) { try { _scene.destroy(); } catch (_) { /* gone */ } _scene = null; }
  if (_sceneRaf) { cancelAnimationFrame(_sceneRaf); _sceneRaf = null; }

  const scene = _scene = createGalaxyScene(el('map-canvas'), {
    transparent: true,
    getState: () => ({
      planets: S.planets, otherNodes: S.otherNodes, edges: S.edges,
      nodeCoords: _map.nodeCoords, bounds: _map.bounds, ownerMap: _map.nodeOwnerMap,
      selected: _map.selected, path: _map.path, ship: S.ship, visibleShips: S.mapVisibleShips,
    }),
    playerColor,
    gaiaColor: GAIA_COLOR,
    now: serverNowEpoch,
    ownColor: () => (S.player ? playerColor(S.player.id) : cssVar('--accent')),
    routeColor: () => (S.player ? playerColor(S.player.id) : cssVar('--accent')),
    clusterMin: MAP_SHIP_CLUSTER_MIN,
    palette: { accent: cssVar('--accent') },
    onPick: handleScenePick,
    onDive: handleSceneDive,
  });

  drawStarfield();
  scene.redraw();

  // Camera: restore the saved scene view, else frame the ship at a readable zoom (fallback: whole galaxy).
  const onboardingPlanet = mapOnboardingPlanet();
  const saved = (!onboardingPlanet && onboardingIsComplete()) ? S.mapCamera3 : null;
  if (saved) {
    scene.setCamera(saved);
  } else {
    scene.fit();
    const shipNode = S.ship && _map.nodeCoords[S.ship.current_node_id];
    if (shipNode) scene.setView(shipNode.x, shipNode.y, 8);
  }
  scene.setInteractive(onboardingIsComplete());
  initMapPanelSwipe();
  initMapSensors();
  const recenterBtn = el('map-recenter-btn');
  if (recenterBtn) recenterBtn.onclick = () => {
    const n = S.ship && _map.nodeCoords[S.ship.current_node_id];
    if (n && _scene) _scene.setView(n.x, n.y, 8);
    else showTopAlert('info', 'No ship to center on.');
  };
  if (_map.pickerOutsideHandler) document.removeEventListener('pointerdown', _map.pickerOutsideHandler, true);
  _map.pickerOutsideHandler = e => {
    const picker = el('map-selection-picker');
    if (!picker || picker.classList.contains('is-hidden')) return;
    if (picker.contains(e.target)) return;
    closeMapSelectionPicker();
  };
  document.addEventListener('pointerdown', _map.pickerOutsideHandler, true);

  if (_map.resizeHandler) window.removeEventListener('resize', _map.resizeHandler);
  _map.resizeHandler = () => { if (!el('map-canvas') || !_scene) return; _scene.resize(); _map.starfieldKey = null; drawStarfield(); };
  window.addEventListener('resize', _map.resizeHandler);

  // The shortest-path line is fetched async by updateMapInfo; redraw as soon as it lands so it isn't
  // delayed until the next dirty tick (drawMap, which the Leaflet path used, is a no-op here).
  let lastPathRef = _map.path;
  let last = performance.now();
  (function loop() {
    if (!el('map-canvas')) {
      _sceneRaf = null;
      if (onboardingIsComplete() && _scene) S.mapCamera3 = _scene.getCamera();
      if (_scene) { try { _scene.destroy(); } catch (_) { /* gone */ } _scene = null; }
      return;
    }
    const now = performance.now();
    const dt = (now - last) / 1000; last = now;
    if (_map.dirty) { _map.dirty = false; scene.redraw(); }
    if (_map.path !== lastPathRef) { lastPathRef = _map.path; scene.redraw(); }
    scene.setInteractive(onboardingIsComplete());
    scene.frame(dt);
    updateMapEtaOverlay();
    positionMapRecenterBtn();
    updateMapOnboardingTarget();
    if (Date.now() - (_map.visibleShipsFetchedAt || 0) >= MAP_VISIBLE_SHIPS_INTERVAL_MS) refreshVisibleShips();
    if (S.ship && S.ship.arrival_epoch_seconds > 0 && !S.ship.paused_epoch_seconds &&
        (travelAnimComplete(S.ship) || serverNowEpoch() >= S.ship.arrival_epoch_seconds) &&
        !_map.shipArrivalRefreshing) {
      _map.shipArrivalRefreshing = true;
      const previousShip = S.ship;
      refreshShipHop(previousShip).finally(() => { _map.shipArrivalRefreshing = false; });
    }
    _sceneRaf = requestAnimationFrame(loop);
  })();
}

register('map', renderThreeMap);


function renderMapSensorContacts(ships = []) {
  if (!ships.length) return '<div class="empty-muted">NO CONTACTS</div>';

  return ships.map(({ ship }) => {
    const selected = String(S.mapSensorTargetId || '') === String(ship.id);
    const hp = Number(ship.hp || 0);
    const hull = Number(ship.hull || 0);
    const hullText = hull > 0 ? `${fmtNumber(hp)}/${fmtNumber(hull)}` : String(hp ? fmtNumber(hp) : '?');
    const hullPct = hull > 0 ? Math.max(0, Math.min(100, Math.round((hp / hull) * 100))) : 0;
    const hullState = hp <= 1 ? 'DISABLED' : hullPct < 35 ? 'DAMAGED' : 'ACTIVE';
    const owner = esc(ownerLabel(ship) || '?');

    return `
      <div class="map-target-row${selected ? ' is-selected' : ''}"
        role="button"
        tabindex="0"
        data-sensor-actions="${ship.id}"
        data-sensor-name="${esc(ship.name)}"
        data-owner-name="${owner}"
        data-dm-owner-id="${ship.owner_id}">
        <div class="map-target-head" data-sensor-select="1">
          <div class="map-target-id">
            <span class="map-target-name">${esc(ship.name)}</span>
            <span class="map-target-owner">${owner}</span>
          </div>
          <div class="map-target-hull">HULL ${hullText}</div>
        </div>
        ${selected ? `
          <div class="map-target-card">
            <div class="map-target-status">
              <span>${hullState}</span>
            </div>
            <div class="map-target-meter"><span style="width:${hullPct}%"></span></div>
            <div class="map-target-actions">
              <button class="btn sensor-detail-btn" type="button" data-map-sensor-action="detail">${rtsIcon('ship')} DETAIL</button>
              <button class="btn sensor-msg-btn" type="button" data-map-sensor-action="dm">${rtsIcon('msg')} MESSAGE</button>
              <button class="btn sensor-profile-detail-btn" type="button" data-map-sensor-action="profile">${rtsIcon('edit')} PROFILE</button>
            </div>
          </div>
        ` : ''}
      </div>
    `;
  }).join('');
}

async function refreshMapSensors() {
  const countEl = el('map-sensor-count');
  const listEl = el('map-sensor-list');
  if (!S.ship) {
    if (countEl) countEl.textContent = fmtNumber(0);
    if (listEl) listEl.innerHTML = '<div class="empty-muted">NO SHIP</div>';
    S.mapDetectedShips = [];
    S.mapSensorTargetId = null;
    return;
  }
  if (shipVisuallyTraveling(S.ship)) {
    if (countEl) countEl.textContent = fmtNumber(0);
    if (listEl) listEl.innerHTML = '<div class="empty-muted">IN TRANSIT</div>';
    S.mapDetectedShips = [];
    S.mapSensorTargetId = null;
    return;
  }
  const ships = await getDetectedShips(S.ship.id);
  S.mapDetectedShips = ships;
  if (S.mapSensorTargetId && !ships.some(({ ship }) => String(ship.id) === String(S.mapSensorTargetId))) {
    S.mapSensorTargetId = null;
  }
  if (countEl) countEl.textContent = fmtNumber(ships.length);
  if (listEl) {
    listEl.innerHTML = renderMapSensorContacts(ships);
    wireMapSensorButtons(listEl);
  }
}

function initMapSensors() {
  const toggle = el('map-sensor-toggle');
  const panel = el('map-sensor-panel');
  if (!toggle || !panel) return;

  const closePanel = () => {
    panel.classList.add('is-hidden');
    toggle.setAttribute('aria-expanded', 'false');
  };

  toggle.onclick = () => {
    const isHidden = panel.classList.toggle('is-hidden');
    toggle.setAttribute('aria-expanded', isHidden ? 'false' : 'true');
    if (!isHidden) {
      el('map-myplanets-panel')?.classList.add('is-hidden');
      el('map-myplanets-toggle')?.setAttribute('aria-expanded', 'false');
      refreshMapSensors().catch(e => showTopAlert('err', errorMessage(e)));
    }
  };

  if (_map.sensorOutsideHandler) {
    document.removeEventListener('pointerdown', _map.sensorOutsideHandler, true);
  }
  _map.sensorOutsideHandler = e => {
    if (panel.classList.contains('is-hidden')) return;
    if (toggle.contains(e.target) || panel.contains(e.target)) return;
    closePanel();
  };
  document.addEventListener('pointerdown', _map.sensorOutsideHandler, true);

  refreshMapSensors().catch(() => {
    const listEl = el('map-sensor-list');
    if (listEl) listEl.innerHTML = '<div class="empty-muted">SCAN FAILED</div>';
  });
  initDmModal();
}

function wireMapSensorButtons(container) {
  if (!container) return;

  const selectContact = row => {
    S.mapSensorTargetId = parseInt(row.dataset.sensorActions, 10);
    container.innerHTML = renderMapSensorContacts(S.mapDetectedShips || []);
    wireMapSensorButtons(container);
  };

  container.querySelectorAll('[data-sensor-actions]').forEach(row => {
    row.onclick = e => {
      const actionBtn = e.target.closest('[data-map-sensor-action]');
      if (actionBtn) return;
      if (e.target.closest('button, input, a')) return;
      selectContact(row);
    };
    row.onkeydown = e => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      selectContact(row);
    };
  });

  container.querySelectorAll('[data-map-sensor-action]').forEach(btn => {
    btn.onclick = e => {
      e.preventDefault();
      e.stopPropagation();
      const row = btn.closest('[data-sensor-actions]');
      if (!row) return;
      const targetShipId = parseInt(row.dataset.sensorActions, 10);
      const action = btn.dataset.mapSensorAction;
      if (action === 'detail') {
        el('map-sensor-panel')?.classList.add('is-hidden');
        el('map-sensor-toggle')?.setAttribute('aria-expanded', 'false');
        navigate('ship', {
          inspect: {
            shipId: targetShipId,
            myShipId: S.ship?.id,
            ownerName: row.dataset.ownerName || null,
            shipName: row.dataset.sensorName || 'Unknown ship',
            returnTo: 'map',
          },
        });
        return;
      }
      if (action === 'profile') {
        const ownerId = parseInt(row.dataset.dmOwnerId, 10);
        if (!ownerId) {
          showTopAlert('err', 'No owner profile available.');
          return;
        }
        el('map-sensor-panel')?.classList.add('is-hidden');
        el('map-sensor-toggle')?.setAttribute('aria-expanded', 'false');
        navigate('player-profile', {
          player_id: ownerId,
          username: row.dataset.ownerName || 'Unknown',
        });
        return;
      }
      if (action === 'dm') {
        const recipientId = parseInt(row.dataset.dmOwnerId, 10);
        const recipientName = row.dataset.sensorName || 'UNKNOWN';
        openDmModal(recipientId, recipientName);
      }
    };
  });
}

function renderDmHistory(messages) {
  if (!messages.length) return '<div class="empty-muted">NO MESSAGES</div>';
  return messages.map(m => {
    const mine = m.sender_id === S.player?.id;
    const ts = new Date(m.created_at * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return `<div class="dm-msg${mine ? ' dm-mine' : ''}">
      <div class="dm-msg-meta">${mine ? 'YOU' : esc(m.sender_username)} · ${ts}</div>
      <div class="dm-msg-text">${esc(m.text)}</div>
    </div>`;
  }).join('');
}

async function openDmModal(recipientId, recipientName) {
  S.dmRecipientId = recipientId;
  el('dm-recipient-name').textContent = recipientName;
  el('dm-history').innerHTML = '<div class="empty-muted">LOADING...</div>';
  el('dm-input').value = '';
  el('dm-modal').classList.add('open');
  try {
    const r = await api('GET', `/ships/${S.ship.id}/dm/${recipientId}`);
    el('dm-history').innerHTML = renderDmHistory(r.messages || []);
    el('dm-history').scrollTop = el('dm-history').scrollHeight;
  } catch (e) {
    el('dm-history').innerHTML = `<div class="empty-muted">${esc(errorMessage(e))}</div>`;
  }
}

function closeDmModal() {
  el('dm-modal').classList.remove('open');
  S.dmRecipientId = null;
}

async function sendDmMessage() {
  const input = el('dm-input');
  const text = input.value.trim();
  if (!text || !S.dmRecipientId || !S.ship) return;
  await withBtn(el('dm-send'), async () => {
    await api('POST', `/ships/${S.ship.id}/dm/${S.dmRecipientId}`, { text });
    input.value = '';
    const r = await api('GET', `/ships/${S.ship.id}/dm/${S.dmRecipientId}`);
    el('dm-history').innerHTML = renderDmHistory(r.messages || []);
    el('dm-history').scrollTop = el('dm-history').scrollHeight;
  });
}

function initDmModal() {
  const closeBtn = el('dm-close');
  const sendBtn = el('dm-send');
  const input = el('dm-input');
  const modal = el('dm-modal');
  if (closeBtn) closeBtn.onclick = closeDmModal;
  if (sendBtn) sendBtn.onclick = sendDmMessage;
  if (input) input.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); sendDmMessage(); } };
  if (modal) modal.onclick = e => { if (e.target === modal) closeDmModal(); };
}

// The galaxy layout (computeGraphLayout / _hash01) lives in galaxy-layout.js — a shared leaf
// module so the Leaflet map, the three.js scene, the perf spike, and a future Vue port all use
// one copy that mirrors game/galaxy_layout.node_positions exactly.

async function reloadMapData() {
  const [planetsData, edgesData, nodesData] = await Promise.all([
    api('GET', '/planets/map'),
    api('GET', '/planets/connections'),
    api('GET', '/nodes/'),
  ]);
  S.planets = planetsData.planets || [];
  noteOwnerColors(S.planets);
  const allNodes = nodesData.nodes || [];
  const planetNodeIds = new Set(S.planets.map(p => p.node_id));
  // Non-planet topology we still render as markers. Planet-type nodes that aren't
  // among our visible planets are hidden planets (free/unassigned, or another player's tutorial
  // reservation): keep them in the layout so their edges stay anchored, but don't surface them
  // as selectable markers — otherwise they show as bare dots you can't actually travel to.
  S.otherNodes = allNodes.filter(n => !planetNodeIds.has(n.id) && n.type !== 'planet');
  S.edges = edgesData.edges || [];

  const nodeIds = allNodes.length ? allNodes.map(n => n.id) : S.planets.map(p => p.node_id);
  // The layout (and its bounds) is a pure function of the node-id set, so recompute it only when
  // that set changes. The galaxy is forward-only — nodes are minted, never removed — so count plus
  // the max id uniquely identifies the set. Conquests and respawns (the frequent galaxy_updated
  // triggers) don't add nodes, so the common reload reuses the cached geometry and skips the O(N)
  // layout + bounds work entirely.
  let maxId = 0;
  for (const id of nodeIds) { if (id > maxId) maxId = id; }
  const layoutSig = `${nodeIds.length}|${maxId}`;
  if (layoutSig !== _map.layoutSig || !_map.bounds) {
    const layout = computeGraphLayout(nodeIds);
    _map.nodeCoords = layout;
    S.nodeCoords = layout;
    const bounds = computeLayoutBounds(layout);
    if (bounds) _map.bounds = bounds;
    _map.layoutSig = layoutSig;
  }
  const layout = _map.nodeCoords;

  // Mirror layout positions onto planet/node objects so the rest of the renderer and
  // the ship/orbit checks keep working in layout space (distinct nodes get distinct
  // float positions, so coordinate equality is effectively node identity). These objects are
  // fresh from the fetch each reload, so this runs even when the layout was reused above.
  for (const p of S.planets) { const c = layout[p.node_id]; if (c) { p.x = c.x; p.y = c.y; p.z = 0; } }
  for (const n of S.otherNodes) { const c = layout[n.id]; if (c) { n.x = c.x; n.y = c.y; n.z = 0; } }

  _map.nodeOwnerMap = {};
  for (const p of S.planets) {
    if (p.node_id && p.owner_id) _map.nodeOwnerMap[p.node_id] = p.owner_id;
  }

  if (S.ship) syncShipTravelAnimation(S.ship);
  // Don't block the first paint on the detectable-ships round-trip: paint the galaxy now and let
  // refreshVisibleShips redraw (it marks the map dirty) once the ships land a moment later.
  refreshVisibleShips();
  _map.dirty = true;
}

// Other players' ships we can detect, refreshed on map open, on galaxy_updated, and throttled
// from the animation loop. Their positions are interpolated per frame from the hop epochs, so
// this only needs to run often enough to pick up ships that started/finished a trip.
async function refreshVisibleShips() {
  try {
    _map.visibleShipsFetchedAt = Date.now();
    S.mapVisibleShips = await getVisibleShips();
    _map.dirty = true;  // ship set may have changed (some appeared/vanished); redraw next frame
  } catch {
    // Leave the previous set in place on a transient failure.
  }
}

const _map = {
  selected: null,
  path: [],
  proj: null,
  // Leaflet map instance + the custom static-graph layer it hosts. The galaxy graph
  // (edges/planets/nodes) is drawn on the graph layer's canvas inside Leaflet's pane, so
  // Leaflet CSS-translates it during a pan (no redraw); ships render on a separate screen-space
  // overlay canvas redrawn every frame. See the layer/projection block below.
  lmap: null,
  graphLayer: null,
  camMoving: false,   // true while Leaflet is animating a pan/zoom, so ships keep tracking it
  starfieldKey: null, // 'W×H' of the last starfield paint, so it only repaints on resize
  animFrame: null,
  // Screen-space hit regions for ship markers, rebuilt every ship-layer frame so tapping a ship
  // picks the marker the user actually sees (positions track orbit/travel motion).
  shipHits: [],
  shipClusterHits: [],
  shipArrivalRefreshing: false,
  visibleShipsFetchedAt: 0,
  nodeCoords: {},
  nodeOwnerMap: {},
  palette: null,
  bounds: null,
  travelPath: [],
  travelPathKey: null,
  lastEtaText: '',
  pathRequestFor: null,
  pickerOutsideHandler: null,
  // Render gating: the loop redraws only when something changed (dirty) or is animating, rather than
  // every frame. lastDrawAt throttles animation-only frames; layoutSig lets reloadMapData skip
  // recomputing the (id-derived) node layout when the node set is unchanged.
  dirty: true,
  lastDrawAt: 0,
  layoutSig: null,
};
const MAP_VISIBLE_SHIPS_INTERVAL_MS = 4000;  // how often to re-poll detectable enemy ships
const MAP_ANIM_FRAME_MS = 33;  // animation-only frames (orbit/travel) throttled to ~30fps
const GALAXY_RELOAD_DEBOUNCE_MS = 1500;  // coalesce bursts of galaxy_updated into one full reload
const MAP_SHIP_CLUSTER_MIN = 4;
const MAP_SHIP_HIT_RADIUS = 22;
const MAP_INITIAL_SCALE = 2.0;
const MAP_MIN_SCALE = window.innerWidth <= 480 ? 1 : 0.5;
const MAP_MAX_SCALE = 50;
const MAP_LABEL_MIN_SCALE = 1.6;   // edges: overview (batched/faint) vs zoomed-in (per-edge)
const MAP_NAME_MIN_SCALE = 6;      // other planets'/nodes' names appear only past this zoom


// Keep the recenter button sitting just above the hideable selection panel, which grows from
// 0 (empty) up to ~38vh: track its height each frame and lift the button to match. Hidden during
// the scripted onboarding, where the camera framing is locked.
function positionMapRecenterBtn() {
  const btn = el('map-recenter-btn');
  const panel = el('map-panel');
  if (!btn || !panel) return;
  const visible = onboardingIsComplete();
  if (btn.hidden !== !visible) btn.hidden = !visible;
  if (!visible) return;
  const bottom = `${panel.offsetHeight + 12}px`;
  if (btn.style.bottom !== bottom) btn.style.bottom = bottom;
}


// Faint deterministic starfield, screen-space (it does NOT pan/zoom), on its own backdrop canvas
// behind the galaxy. Repainted only when the viewport size changes.
function drawStarfield() {
  const canvas = el('map-starfield');
  if (!canvas) return;
  const W = canvas.clientWidth || window.innerWidth;
  const H = canvas.clientHeight || window.innerHeight;
  const key = `${W}x${H}`;
  if (_map.starfieldKey === key && canvas.width) return;
  _map.starfieldKey = key;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  canvas.style.width = `${W}px`;
  canvas.style.height = `${H}px`;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  const pal = _map.palette || mapPalette();
  ctx.fillStyle = hexAlpha(pal.textMuted, 0.16);
  for (let i = 0; i < 160; i++) {
    const sx = _hash01(i * 2 + 1) * W, sy = _hash01(i * 2 + 7) * H;
    ctx.beginPath(); ctx.arc(sx, sy, _hash01(i * 2 + 13) < 0.18 ? 1.3 : 0.7, 0, Math.PI * 2); ctx.fill();
  }
}


function initMapPanelSwipe() {
  const panel = el('map-panel');
  const handle = el('map-panel-handle');
  if (!panel || !handle) return;
  let startY = 0, dy = 0, active = false;

  handle.addEventListener('touchstart', e => {
    if (panel.classList.contains('is-empty')) return;
    startY = e.touches[0].clientY;
    dy = 0;
    active = true;
  }, { passive: true });

  handle.addEventListener('touchmove', e => {
    if (!active) return;
    dy = Math.max(0, e.touches[0].clientY - startY);
    panel.style.transform = `translateY(${dy}px)`;
  }, { passive: true });

  const endSwipe = () => {
    if (!active) return;
    active = false;
    if (dy > 60) {
      panel.style.transform = '';
      _map.selected = null;
      updateMapInfo(null);
    } else {
      panel.style.transition = 'transform .2s ease';
      panel.style.transform = 'translateY(0)';
      panel.addEventListener('transitionend', () => {
        panel.style.transition = '';
        panel.style.transform = '';
      }, { once: true });
    }
  };

  handle.addEventListener('touchend', endSwipe);
  handle.addEventListener('touchcancel', endSwipe);
}

function updateMapInfo(item) {
  const info = el('map-info');
  const actions = el('map-actions');
  const panel = el('map-panel');
  if (!item) {
    panel?.classList.add('is-empty');
    if (panel) delete panel.dataset.selectedNodeId;
    info.innerHTML = '';
    actions.innerHTML = '';
    _map.path = [];
    updateMapOnboardingTarget();
    return;
  }

  panel?.classList.remove('is-empty');
  actions.innerHTML = '';

  const addBtn = (cls, text, fn, attrs = {}) => {
    const b = document.createElement('button');
    b.className = `btn ${cls} btn-full map-context-btn`;
    b.innerHTML = text;
    Object.entries(attrs).forEach(([key, value]) => {
      if (value !== undefined && value !== null) b.setAttribute(key, value);
    });
    b.onclick = fn;
    actions.appendChild(b);
  };

  if (item.__shipKind) {
    // A ship selection isn't a node target, so clear any node marker / route preview left by a
    // prior planet pick.
    if (panel) delete panel.dataset.selectedNodeId;
    _map.path = [];
    renderShipContext(item, info, addBtn);
    updateMapOnboardingTarget();
    document.dispatchEvent(new CustomEvent('map:rendered'));
    return;
  }

  const isPlanet = item.node_id !== undefined;
  const nodeId = isPlanet ? item.node_id : item.id;
  if (panel) panel.dataset.selectedNodeId = String(nodeId);
  _map.path = [];
  _map.pathRequestFor = nodeId;
  if (S.ship?.current_node_id && nodeId !== S.ship.current_node_id) {
    api('GET', `/ships/${S.ship.id}/path/${nodeId}`)
      .then(r => {
        if (_map.pathRequestFor === nodeId) {
          _map.path = r.path || [];
        }
      })
      .catch(() => {});
  }

  const isShipHere = shipAtNode(S.ship, nodeId);
  const isShipDestination = S.ship && !shipVisuallyArrived(S.ship) &&
    S.ship.destination_node_id === nodeId;
  const addMoveBtn = () => {
    if (S.ship && !isShipHere && !isShipDestination) {
      const blockedByOnboarding = blocksOnboardingReturnToCapital(item);
      addBtn('btn-primary', `${rtsIcon('ship')} Move Here`, () => moveShipTo(item), {
        'data-map-action': 'move',
        'data-map-node-id': nodeId,
        'aria-disabled': blockedByOnboarding ? 'true' : undefined,
        'disabled': blockedByOnboarding ? '' : undefined,
        'title': blockedByOnboarding ? 'Finish the guided route before returning home.' : undefined,
      });
    }
  };

  if (isPlanet) {
    const planet = item;
    const isOwner = planet.owner_id === S.player?.id;
    info.innerHTML = `
      <div class="row">
        <span class="entity-name planet-title-inline">
          <span class="planet-title-name">${rtsIcon('planet')} ${esc(planet.name || 'Unclaimed planet')}</span>
          ${planet.is_capital ? `<span class="chip chip-warn planet-capital-inline">${rtsIcon('capital')} Capital</span>` : ''}
        </span>
        <span class="chip chip-accent">Level ${fmtNumber(planet.level)}</span>
      </div>
      ${row('Owner', planet.owner_id ? `<button class="btn btn-ghost owner-profile-btn planet-owner-name-link${isOwner ? ' text-self' : ''}" data-profile-id="${planet.owner_id}" data-profile-name="${esc(planet.owner?.username || ownerLabel(planet))}">${ownerLabel(planet)}</button>` : ownerLabel(planet))}
      ${planet.ball_color ? row('Produces', ballColorEmoji(planet.ball_color)) : ''}
    `;
    const ownerBtn = info.querySelector('[data-profile-id]');
    if (ownerBtn) ownerBtn.onclick = () => navigate('player-profile', {
      player_id: parseInt(ownerBtn.dataset.profileId),
      username: ownerBtn.dataset.profileName,
      returnTo: 'map',
    });
    if (isOwner) {
      addBtn('btn-ghost', `${rtsIcon('planet')} Manage planet`, () => { S.currentPlanet = planet; navigate('planet', { planet }); });
      addMoveBtn();
    } else {
      addBtn('btn-ghost', `${rtsIcon('planet')} Planet detail`, () => { S.currentPlanet = planet; navigate('planet', { planet }); });
      if (isShipHere) {
        // Occupied planets are taken by force (Conquer); neutral ones are settled (Claim).
        const occupied = !!planet.owner_id;
        const claimLabel = occupied ? `${rtsIcon('attack')} Conquer planet` : `${rtsIcon('flag')} Claim planet`;
        addBtn('btn-primary', claimLabel, () => { S.currentPlanet = planet; navigate('planet', { planet }); });
      } else addMoveBtn();
    }
  } else {
    const typeIcon = rtsIcon('space');
    info.innerHTML = `
      <div class="row"><span class="label">${typeIcon} ${esc(item.name)}</span><span class="chip">${item.type}</span></div>
    `;
    addMoveBtn();
  }
  updateMapOnboardingTarget();
  document.dispatchEvent(new CustomEvent('map:rendered'));
}

// Render the bottom panel for a tapped ship, reusing the planet box's markup/classes. Own ship
// gets a link to its detail screen; an identified foreign ship gets read-only detail, message,
// and player-profile actions; an unidentified contact shows minimal intel with no actions.
function renderShipContext(item, info, addBtn) {
  const { __shipKind: kind, ship } = item;

  if (kind === 'own') {
    const traveling = shipVisuallyTraveling(S.ship);
    info.innerHTML = `
      <div class="row">
        <span class="entity-name">${rtsIcon('ship')} ${esc(ship.name || 'Your ship')}</span>
        <span class="chip chip-accent">Your ship</span>
      </div>
      ${row('Status', traveling ? `In transit · ${esc(eta(Math.max(0, shipEtaSecs(S.ship))))}` : 'Docked')}
    `;
    addBtn('btn-ghost', `${rtsIcon('ship')} Ship detail`, () => navigate('ship'));
    return;
  }

  // Foreign ship marker. 'contact'-tier blips carry no identity, so there's nothing to act on.
  const identified = ship.tier === 'intel' && ship.owner_id != null;
  if (!identified) {
    info.innerHTML = `
      <div class="row">
        <span class="entity-name">${rtsIcon('ship')} Unidentified contact</span>
        <span class="chip">contact</span>
      </div>
      ${row('Intel', 'Out of identification range')}
    `;
    return;
  }

  const shipName = ship.name || 'Unknown ship';
  // Best-effort owner name from the sensor list if it's loaded (markers don't carry it); the
  // profile and recon screens resolve the real name themselves when it's missing here.
  const known = (S.mapDetectedShips || []).find(e => String(e.ship?.owner_id) === String(ship.owner_id));
  const ownerName = known ? ownerLabel(known.ship) : null;

  info.innerHTML = `
    <div class="row">
      <span class="entity-name">${rtsIcon('ship')} ${esc(shipName)}</span>
      <span class="chip chip-accent">Contact</span>
    </div>
    ${ownerName ? row('Owner', esc(ownerName)) : ''}
  `;

  addBtn('btn-ghost', `${rtsIcon('ship')} Ship detail`, () => navigate('ship', {
    inspect: { shipId: ship.id, myShipId: S.ship?.id, ownerName, shipName, returnTo: 'map' },
  }));
  addBtn('btn-ghost', `${rtsIcon('msg')} Message`, () => openDmModal(ship.owner_id, shipName));
  addBtn('btn-ghost', `${rtsIcon('edit')} Player profile`, () => navigate('player-profile', {
    player_id: ship.owner_id,
    username: ownerName || undefined,
    returnTo: 'map',
  }));
}

async function moveShipTo(dest) {
  if (!S.ship) return;
  if (blocksOnboardingReturnToCapital(dest)) {
    showTopAlert('info', 'First voyage already plotted. Reach the colony before returning home.');
    return;
  }
  const btn = el('map-actions')?.querySelector('.btn-primary');
  clearTopAlert();
  await withBtn(btn, async () => {
    const destNodeId = dest.node_id ?? dest.id;
    const result = await api('POST', `/ships/${S.ship.id}/move`, {
      destination_node_id: destNodeId,
    });
    // Server path replaces client-side Dijkstra for travel visualization.
    S.ship.serverPath = result.path && result.path.length ? result.path : null;
    _map.travelPathKey = null;
    // Update from-position: may differ from previous current_node if the ship
    // reversed mid-hop (current_node_id switches to the hop's far end).
    if (result.current_node_id && result.current_node_id !== S.ship.current_node_id) {
      const fromCoords = _map.nodeCoords[result.current_node_id];
      if (fromCoords) {
        S.ship.x = fromCoords.x;
        S.ship.y = fromCoords.y;
        S.ship.z = fromCoords.z;
      }
      S.ship.current_node_id = result.current_node_id;
    }
    S.ship.dest_x = dest.x;
    S.ship.dest_y = dest.y;
    S.ship.dest_z = dest.z;
    S.ship.destination_node_id = result.destination_node_id;
    S.ship.next_hop_node_id = result.next_hop_node_id;
    S.ship.arrival_epoch_seconds = result.arrival_epoch_seconds;
    S.ship.departure_epoch_seconds = result.departure_epoch_seconds;
    S.ship.final_arrival_epoch_seconds = result.final_arrival_epoch_seconds;
    RT.travelAnim = createTravelAnim(S.ship, result.eta_seconds);
    S.currentPlanet = null;
    _map.selected = null;
    _map.dirty = true;
    updateMapInfo(null);
    // Keep scripted onboarding on Beat 3 while traveling; arrival completes it.
    refreshMissionObjective().catch(() => {});
  });
}

onSSEEvent('planet', (data) => {
  if (data.node_id !== undefined) {
    _map.nodeOwnerMap[data.node_id] = data.owner_id ?? null;
    if (S.route === 'map') _map.dirty = true;
  }
});
// Coalesce bursts of galaxy_updated (NPC raids / claims can fire many in seconds) into at most
// one full reload per window, and only while the map is open — every other screen reloads its own
// data on entry and node coordinates are deterministic from the id, so an off-map reload buys
// nothing. Opening the map always reloads fresh in register('map').
let _galaxyReloadTimer = null;
function scheduleGalaxyReload() {
  if (S.route !== 'map' || _galaxyReloadTimer) return;
  _galaxyReloadTimer = setTimeout(() => {
    _galaxyReloadTimer = null;
    if (S.route === 'map') reloadMapData().catch(() => {});
  }, GALAXY_RELOAD_DEBOUNCE_MS);
}
onSSEEvent('galaxy_updated', scheduleGalaxyReload);
onSSEEvent('foreign_ship', () => {
  if (S.route === 'map' && !shipVisuallyTraveling(S.ship)) {
    refreshMapSensors().catch(() => {});
  }
});
onSSEEvent('chat', (msg) => {
  // Live-append an incoming DM if its conversation is open
  if (S.dmRecipientId == null || msg.sender_id !== S.dmRecipientId) return;
  const hist = el('dm-history');
  if (hist.querySelector('.empty-muted')) hist.innerHTML = '';
  hist.insertAdjacentHTML('beforeend', renderDmHistory([msg]));
  hist.scrollTop = hist.scrollHeight;
});

export { moveShipTo, reloadMapData, _map };
