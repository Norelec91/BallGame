import {
  S, api, errorMessage, eta, esc, ownerLabel, row, navigate, el, main, alert_,
  register, loadShip, shipAtNode, shipVisuallyTraveling,
  shipVisuallyArrived, activeTravelAnim, travelAnimComplete, serverNowEpoch,
  clamp01, playerColor, withBtn, showTopAlert, clearTopAlert, createTravelAnim,
  refreshShipHop, onSSEEvent, ballColorEmoji, rtsIcon,
  getDetectedShips, STANCE_LABELS,
  openAttackPreviewModal, openAttackResultModal,
  refreshMissionObjective,
  fmtNumber,
} from './app-core.js';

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

function selectMapItem(item) {
  _map.selected = item || null;
  updateMapInfo(_map.selected);
  if (item && _map.proj) centerOn(item.x, item.y, item.z ?? 0);
  drawMap();
}

function updateMapOnboardingTarget() {
  const marker = el('map-onboarding-target');
  if (!marker) return;

  const planet = mapOnboardingPlanet();
  const nodeId = planet?.node_id ? Number(planet.node_id) : null;
  const selectedNodeId = _map.selected ? Number(_map.selected.node_id ?? _map.selected.id) : null;
  const travelingToTarget = nodeId && Number(S.ship?.destination_node_id) === nodeId && shipVisuallyTraveling(S.ship);

  if (!planet || !_map.proj || selectedNodeId === nodeId || travelingToTarget) {
    marker.hidden = true;
    marker.onclick = null;
    return;
  }

  const [px, py] = projectCanvas(planet.x, planet.y, planet.z ?? 0);
  marker.hidden = false;
  marker.style.left = `${px}px`;
  marker.style.top = `${py}px`;
  marker.setAttribute('aria-label', `Select ${planet.name}`);
  marker.title = `Select ${planet.name}`;
  marker.onclick = e => {
    e.preventDefault();
    e.stopPropagation();
    selectMapItem(planet);
  };
}

// Screen: Map
register('map', async () => {
  main().innerHTML = `
    <div id="map-screen">
      <canvas id="map-canvas"></canvas>
      <button id="map-onboarding-target" class="map-onboarding-target" type="button" hidden></button>
      <div class="map-tools">
        <button id="map-sensor-toggle" class="map-sensor-toggle" type="button" aria-expanded="false">
          <span class="map-sensor-label">${rtsIcon('sensor')} SENSOR</span>
          <span id="map-sensor-count" class="map-sensor-count">${fmtNumber(0)}</span>
        </button>
      </div>
      <div id="map-sensor-panel" class="map-sensor-panel section is-hidden">
        <div class="card-title secondary-title">SENSORS</div>
        <div class="map-sensor-controls">
          <button id="map-stance-btn" class="btn btn-ghost btn-sm map-stance-btn" data-stance="${S.ship?.stance || 'neutral'}" type="button" title="Set combat stance">${rtsIcon('attack')} STANCE: <strong id="map-stance-label">${STANCE_LABELS[S.ship?.stance || 'neutral'] || 'Neutral'}</strong></button>
        </div>
        <div id="map-sensor-list" class="map-sensor-list"><div class="empty-muted">SCANNING...</div></div>
      </div>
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

  S.mapOffset = { x: 0, y: 0 };
  S.mapScale = window.innerWidth <= 480 ? MAP_INITIAL_SCALE * 2.2 : MAP_INITIAL_SCALE;
  _map.selected = null;
  _map.dragMoved = false;
  _map.pointers = {};
  _map.pinchDist = null;
  _map.targetOffset = { x: 0, y: 0 };
  _map.travelPath = [];
  _map.travelPathKey = null;
  _map.palette = mapPalette();
  drawMap();
  const onboardingPlanet = mapOnboardingPlanet();
  const focusPlanet = onboardingPlanet || S.currentPlanet || (S.ship && S.planets.find(p =>
    p.x === S.ship.x && p.y === S.ship.y && p.z === S.ship.z
  ));
  if (_map.proj) {
    if (onboardingPlanet) {
      // Tutorial map shows only the capital and the colony; the default zoom would
      // stretch those two nodes to opposite edges, making the colony look far away.
      // Frame both together with margin so it reads as a short hop from home.
      fitTutorialMapView();
    } else {
      const focusX = focusPlanet ? focusPlanet.x : _map.proj.minX + _map.proj.rangeX / 2;
      const focusY = focusPlanet ? focusPlanet.y : _map.proj.minY + _map.proj.rangeY / 2;
      const focusZ = focusPlanet ? focusPlanet.z ?? 0 : _map.proj.minZ + _map.proj.rangeZ / 2;
      centerOn(focusX, focusY, focusZ);
    }
    S.mapOffset.x = _map.targetOffset.x;
    S.mapOffset.y = _map.targetOffset.y;
    drawMap();
  }

  if (_map.animFrame) cancelAnimationFrame(_map.animFrame);
  (function loop() {
    if (!el('map-canvas')) { _map.animFrame = null; return; }
    const tdx = _map.targetOffset.x - S.mapOffset.x;
    const tdy = _map.targetOffset.y - S.mapOffset.y;
    if (Math.abs(tdx) > 0.5 || Math.abs(tdy) > 0.5) {
      S.mapOffset.x += tdx * 0.08;
      S.mapOffset.y += tdy * 0.08;
    } else {
      S.mapOffset.x = _map.targetOffset.x;
      S.mapOffset.y = _map.targetOffset.y;
    }
    drawMap();
    if (S.ship && S.ship.arrival_epoch_seconds > 0 && !S.ship.paused_epoch_seconds &&
        (travelAnimComplete(S.ship) || serverNowEpoch() >= S.ship.arrival_epoch_seconds) &&
        !_map.shipArrivalRefreshing) {
      _map.shipArrivalRefreshing = true;
      const previousShip = S.ship;
      refreshShipHop(previousShip)
        .then(async () => {
          drawMap();
          updateMapInfo(_map.selected);
          refreshMapSensors().catch(() => {});
          const obj = await refreshMissionObjective().catch(() => null);
          // Onboarding claim beat: open the just-reached colony's planet screen so the
          // Colonize control is in view for the guide to highlight.
          if (obj && String(obj.action || '') === 'colonize') {
            const colony = S.planets.find(p => !p.owner_id && shipAtNode(S.ship, p.node_id));
            if (colony) navigate('planet', { planet: colony });
          }
        })
        .finally(() => { _map.shipArrivalRefreshing = false; });
    }
    _map.animFrame = requestAnimationFrame(loop);
  })();

  initMapPanelSwipe();
  initMapSensors();
  document.dispatchEvent(new CustomEvent('map:rendered'));

  const canvas = el('map-canvas');

  canvas.addEventListener('click', e => {
    if (_map.dragMoved) return;
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    let hit = null;
    if (_map.proj) {
      let bestDist = Infinity;
      for (const item of [...S.planets, ...(S.otherNodes || [])]) {
        const [px, py] = projectCanvas(item.x, item.y, item.z ?? 0);
        const d = Math.hypot(mx - px, my - py);
        if (d < 18 && d < bestDist) { hit = item; bestDist = d; }
      }
    }
    selectMapItem(hit);
  });

  canvas.addEventListener('pointerdown', e => {
    canvas.setPointerCapture(e.pointerId);
    _map.pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
    _map.dragMoved = false;
    _map.dragStart = { x: e.clientX, y: e.clientY };
  });

  canvas.addEventListener('pointermove', e => {
    if (!_map.pointers[e.pointerId]) return;
    const prev = _map.pointers[e.pointerId];
    const ids = Object.keys(_map.pointers);
    if (ids.length === 1) {
      const dx = e.clientX - prev.x;
      const dy = e.clientY - prev.y;
      if (_map.dragStart) {
        const tdx = e.clientX - _map.dragStart.x;
        const tdy = e.clientY - _map.dragStart.y;
        if (Math.abs(tdx) > 8 || Math.abs(tdy) > 8) _map.dragMoved = true;
      }
      if (_map.dragMoved) {
        S.mapOffset.x += dx;
        S.mapOffset.y += dy;
        _map.targetOffset.x += dx;
        _map.targetOffset.y += dy;
      }
    } else if (ids.length === 2) {
      _map.pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
      const pts = Object.values(_map.pointers);
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      if (_map.pinchDist !== null) {
        const rect = canvas.getBoundingClientRect();
        const cx = (pts[0].x + pts[1].x) / 2 - rect.left;
        const cy = (pts[0].y + pts[1].y) / 2 - rect.top;
        applyZoom(cx, cy, dist / _map.pinchDist);
      }
      _map.pinchDist = dist;
      return;
    }
    _map.pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
  });

  const endPointer = e => {
    delete _map.pointers[e.pointerId];
    if (Object.keys(_map.pointers).length < 2) _map.pinchDist = null;
  };
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);

  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    applyZoom(e.clientX - rect.left, e.clientY - rect.top, e.deltaY < 0 ? 1.15 : 1 / 1.15);
  }, { passive: false });
});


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
              <span>${fmtNumber(hullPct || 0)}% INTEGRITY</span>
            </div>
            <div class="map-target-meter"><span style="width:${hullPct}%"></span></div>
            <div class="map-target-actions">
              <button class="btn sensor-profile-detail-btn" type="button" data-map-sensor-action="profile">${rtsIcon('edit')} PROFILE</button>
              <button class="btn sensor-msg-btn" type="button" data-map-sensor-action="dm">${rtsIcon('msg')} MESSAGE</button>
              <button class="btn btn-danger sensor-attack-btn" type="button" data-map-sensor-action="attack">${rtsIcon('attack')} ATTACK</button>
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

const MAP_STANCE_ORDER = ['neutral', 'aggressive', 'defensive', 'evasive'];

function nextMapStance(current) {
  const idx = MAP_STANCE_ORDER.indexOf(current || 'neutral');
  return MAP_STANCE_ORDER[(idx + 1) % MAP_STANCE_ORDER.length];
}

function refreshMapStanceLabel() {
  const stance = S.ship?.stance || 'neutral';
  const lbl = el('map-stance-label');
  const btn = el('map-stance-btn');
  if (lbl) lbl.textContent = STANCE_LABELS[stance] || 'Neutral';
  if (btn) {
    btn.dataset.stance = stance;
    btn.title = `Toggle combat stance: ${STANCE_LABELS[stance] || 'Neutral'}`;
    btn.setAttribute('aria-label', `Toggle combat stance. Current stance: ${STANCE_LABELS[stance] || 'Neutral'}`);
  }
}

function wireMapStanceButton() {
  const stanceBtn = el('map-stance-btn');
  if (!stanceBtn) return;
  refreshMapStanceLabel();
  stanceBtn.onclick = () => {
    if (!S.ship?.id) {
      showTopAlert('err', 'No active ship');
      return;
    }
    withBtn(stanceBtn, async () => {
      const nextStance = nextMapStance(S.ship.stance);
      await api('POST', `/ships/${S.ship.id}/set-stance`, { stance: nextStance });
      S.ship.stance = nextStance;
      refreshMapStanceLabel();
    });
  };
}

function initMapSensors() {
  const toggle = el('map-sensor-toggle');
  const panel = el('map-sensor-panel');
  if (!toggle || !panel) return;
  wireMapStanceButton();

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

async function doMapSensorAction(targetShipId, btn, apiSuffix, targetName, stance = null) {
  await withBtn(btn, async () => {
    const body = { target_ship_id: targetShipId };
    if (stance !== null) body.stance = stance;
    const r = await api('POST', `/ships/${S.ship.id}/${apiSuffix}`, body);
    await loadShip();
    await refreshMapSensors();
    drawMap();
    updateMapInfo(_map.selected);
    openAttackResultModal(r, targetName);
  });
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
      if (action === 'attack') {
        const targetEntry = (S.mapDetectedShips || []).find(entry => String(entry.ship?.id) === String(targetShipId));
        const targetName = targetEntry?.ship?.name || row.dataset.sensorName || 'target';
        openAttackPreviewModal(targetEntry?.ship || { id: targetShipId, name: row.dataset.sensorName, owner_id: parseInt(row.dataset.dmOwnerId, 10) }, async confirmBtn => {
          await doMapSensorAction(targetShipId, confirmBtn || btn, 'attack-ship', targetName, S.ship.stance || 'neutral');
        });
      } else if (action === 'dm') {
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

async function reloadMapData() {
  const [planetsData, edgesData, nodesData] = await Promise.all([
    api('GET', '/planets/?limit=5000'),
    api('GET', '/planets/connections'),
    api('GET', '/nodes/'),
  ]);
  S.planets = planetsData.planets || [];
  const planetNodeIds = new Set(S.planets.map(p => p.node_id));
  S.otherNodes = (nodesData.nodes || []).filter(n => !planetNodeIds.has(n.id));
  S.edges = edgesData.edges || [];
  _map.nodeCoords = {};
  for (const n of (nodesData.nodes || [])) {
    _map.nodeCoords[n.id] = { x: n.x, y: n.y, z: n.z ?? 0 };
  }
  _map.nodeOwnerMap = {};
  for (const p of S.planets) {
    if (p.node_id && p.owner_id) _map.nodeOwnerMap[p.node_id] = p.owner_id;
  }
  const allNodes = nodesData.nodes || S.planets;
  if (allNodes.length) {
    const xs = allNodes.map(n => n.x);
    const ys = allNodes.map(n => n.y);
    const zs = allNodes.map(n => n.z ?? 0);
    const minX = Math.min(...xs), maxX = Math.max(...xs);
    const minY = Math.min(...ys), maxY = Math.max(...ys);
    const minZ = Math.min(...zs), maxZ = Math.max(...zs);
    _map.bounds = { minX, rangeX: maxX - minX || 1, minY, rangeY: maxY - minY || 1, minZ, rangeZ: maxZ - minZ || 1 };
  }
  if (S.route === 'map') drawMap();
}

const _map = {
  selected: null,
  path: [],
  proj: null,
  animFrame: null,
  dragMoved: false,
  dragStart: null,
  pointers: {},
  pinchDist: null,
  targetOffset: { x: 0, y: 0 },
  shipArrivalRefreshing: false,
  nodeCoords: {},
  nodeOwnerMap: {},
  palette: null,
  bounds: null,
  travelPath: [],
  travelPathKey: null,
  pathRequestFor: null,
};
const MAP_INITIAL_SCALE = 2.1;
const MAP_MIN_SCALE = window.innerWidth <= 480 ? 1.2 : 0.7;
const MAP_MAX_SCALE = 10;
const MAP_LABEL_MIN_SCALE = 1.6;

function projectCanvas(gx, gy, gz = 0) {
  const { minX, rangeX, minY, rangeY, minZ, rangeZ, W, H, pad } = _map.proj;
  const zFrac = rangeZ > 0 ? (gz - minZ) / rangeZ : 0;
  const inner = W - pad * 2;
  const bx = pad + ((gx - minX) / rangeX) * inner - zFrac * inner * 0.25;
  const by = pad + ((gy - minY) / rangeY) * (H - pad * 2) - zFrac * (H - pad * 2) * 0.15;
  return [bx * S.mapScale + S.mapOffset.x, by * S.mapScale + S.mapOffset.y];
}

function centerOn(gameX, gameY, gameZ = 0) {
  const { minX, rangeX, minY, rangeY, minZ, rangeZ, W, H, pad } = _map.proj;
  const panelEl = el('map-panel');
  const panelH = (panelEl && !panelEl.classList.contains('is-empty')) ? panelEl.scrollHeight : 0;
  const zFrac = rangeZ > 0 ? (gameZ - minZ) / rangeZ : 0;
  const inner = W - pad * 2;
  _map.targetOffset.x = W / 2 - (pad + ((gameX - minX) / rangeX) * inner - zFrac * inner * 0.25) * S.mapScale;
  _map.targetOffset.y = (H - panelH) / 2 - (pad + ((gameY - minY) / rangeY) * (H - pad * 2) - zFrac * (H - pad * 2) * 0.15) * S.mapScale;
}

// Pre-scale (mapScale-independent) canvas position of a game coordinate.
function mapBasePoint(gx, gy, gz = 0) {
  const { minX, rangeX, minY, rangeY, minZ, rangeZ, W, H, pad } = _map.proj;
  const zFrac = rangeZ > 0 ? (gz - minZ) / rangeZ : 0;
  const inner = W - pad * 2;
  const bx = pad + ((gx - minX) / rangeX) * inner - zFrac * inner * 0.25;
  const by = pad + ((gy - minY) / rangeY) * (H - pad * 2) - zFrac * (H - pad * 2) * 0.15;
  return { bx, by };
}

// Tutorial framing: pick a zoom that fits the visible nodes (capital + colony) with
// margin and center on their midpoint, so they read as close together rather than
// stretched edge-to-edge by the default zoom. Travel time is unaffected (edge weight).
function fitTutorialMapView() {
  if (!_map.proj || !_map.bounds) return;
  const { minX, rangeX, minY, rangeY, minZ, rangeZ } = _map.bounds;
  const a = mapBasePoint(minX, minY, minZ);
  const b = mapBasePoint(minX + rangeX, minY + rangeY, minZ + rangeZ);
  const dx = Math.abs(a.bx - b.bx);
  const dy = Math.abs(a.by - b.by);
  const panelEl = el('map-panel');
  const panelH = (panelEl && !panelEl.classList.contains('is-empty')) ? panelEl.scrollHeight : 0;
  const availW = _map.proj.W * 0.55;
  const availH = Math.max(80, _map.proj.H - panelH) * 0.55;
  let scale = Math.min(dx > 1 ? availW / dx : Infinity, dy > 1 ? availH / dy : Infinity);
  if (!isFinite(scale) || scale <= 0) scale = MAP_INITIAL_SCALE;
  S.mapScale = Math.min(scale, MAP_INITIAL_SCALE);
  centerOn(minX + rangeX / 2, minY + rangeY / 2, minZ + rangeZ / 2);
}

function applyZoom(cx, cy, factor) {
  const newScale = Math.max(MAP_MIN_SCALE, Math.min(MAP_MAX_SCALE, S.mapScale * factor));
  const eff = newScale / S.mapScale;
  S.mapOffset.x = cx - (cx - S.mapOffset.x) * eff;
  S.mapOffset.y = cy - (cy - S.mapOffset.y) * eff;
  S.mapScale = newScale;
  _map.targetOffset.x = S.mapOffset.x;
  _map.targetOffset.y = S.mapOffset.y;
}

function drawShipMarker(ctx, x, y, angle, size = 7, pal = null, color = null) {
  const p = pal || mapPalette();
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.beginPath();
  ctx.moveTo(size, 0);
  ctx.lineTo(-size * 0.65, -size * 0.55);
  ctx.lineTo(-size * 0.35, 0);
  ctx.lineTo(-size * 0.65, size * 0.55);
  ctx.closePath();
  ctx.fillStyle = color || (S.player ? playerColor(S.player.id) : p.warn);
  ctx.fill();
  ctx.restore();
}

function drawMap() {
  const canvas = el('map-canvas');
  if (!canvas) return;
  const dpr = window.devicePixelRatio || 1;
  const W = canvas.offsetWidth;
  const H = canvas.offsetHeight || canvas.offsetWidth;
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);

  const pal = _map.palette || mapPalette();

  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, W, H);

  if (!S.planets.length || !_map.bounds) {
    updateMapOnboardingTarget();
    return;
  }

  const { minX, rangeX, minY, rangeY, minZ = 0, rangeZ = 1 } = _map.bounds;
  const pad = 42;
  _map.proj = { minX, rangeX, minY, rangeY, minZ, rangeZ, W, H, pad };

  // Grid dots
  ctx.fillStyle = hexAlpha(pal.accent, 0.07);
  for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) {
    const [gx, gy] = projectCanvas(minX + (rangeX * i / 7), minY + (rangeY * j / 7));
    ctx.beginPath(); ctx.arc(gx, gy, 1, 0, Math.PI * 2); ctx.fill();
  }

  const nodeCoords = _map.nodeCoords;

  // Graph edges
  if (S.edges.length) {
    ctx.save();
    ctx.lineWidth = 1;
    for (const e of S.edges) {
      const [ax, ay] = projectCanvas(e.ax, e.ay, e.az ?? 0);
      const [bx, by] = projectCanvas(e.bx, e.by, e.bz ?? 0);
      const ownerA = _map.nodeOwnerMap?.[e.a_id];
      const ownerB = _map.nodeOwnerMap?.[e.b_id];
      ctx.strokeStyle = (ownerA && ownerA === ownerB)
        ? hexAlpha(playerColor(ownerA), 0.45)
        : hexAlpha(pal.accent, 0.14);
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();
    }
    ctx.restore();
  }

  const pathNodeSet = new Set(_map.path.length > 1 ? _map.path : []);
  const selectedNodeId = _map.selected ? (_map.selected.node_id ?? _map.selected.id) : null;

  const drawOrbit = (px, py, r) => {
    const angle = (Date.now() / 1200) % (Math.PI * 2);
    drawShipMarker(ctx, px + Math.cos(angle) * (r + 7), py + Math.sin(angle) * (r + 7), angle + Math.PI / 2, 5, pal);
  };

  const drawMapLabel = (px, py, r, name, isSelected, showAlways) => {
    if (!isSelected && !showAlways) return;
    ctx.fillStyle = isSelected ? pal.textBright : pal.textMuted;
    ctx.font = `${isSelected ? 10 : 9}px ${pal.mono}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(name, px, py + r + 4);
    ctx.textAlign = 'start';
    ctx.textBaseline = 'alphabetic';
  };

  S.planets.forEach(p => {
    const [px, py] = projectCanvas(p.x, p.y, p.z ?? 0);
    const isSelected = selectedNodeId === p.node_id;
    const isShipHere = shipAtNode(S.ship, p.node_id);
    const isOwned = p.owner_id === S.player?.id;
    const isOnPath = pathNodeSet.has(p.node_id);
    const r = isSelected ? 8 : (S.mapScale < 1.2 ? 3.5 : 5);

    if (isOnPath && !isSelected) {
      ctx.beginPath();
      ctx.arc(px, py, r + 5, 0, Math.PI * 2);
      ctx.strokeStyle = hexAlpha(pal.accent, 0.55);
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    ctx.beginPath();
    ctx.arc(px, py, r, 0, Math.PI * 2);
    if (isOnPath && !isSelected) ctx.fillStyle = hexAlpha(pal.accent, 0.85);
    else if (isOwned) ctx.fillStyle = playerColor(S.player.id);
    else if (p.owner_id) ctx.fillStyle = playerColor(p.owner_id);
    else ctx.fillStyle = pal.border;
    ctx.fill();

    if (isSelected) {
      ctx.beginPath();
      ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.strokeStyle = pal.accent;
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    if (isShipHere) drawOrbit(px, py, r);
    const showLabel = isSelected || ((isOwned || isShipHere) && S.mapScale >= 1.3) || S.mapScale >= MAP_LABEL_MIN_SCALE;
    drawMapLabel(px, py, r, p.name, isSelected, showLabel);
  });

  // Non-planet nodes (asteroids, stations)
  for (const n of (S.otherNodes || [])) {
    const [px, py] = projectCanvas(n.x, n.y, n.z ?? 0);
    const isSelected = selectedNodeId === n.id;
    const isShipHere = shipAtNode(S.ship, n.id);
    const isOnPath = pathNodeSet.has(n.id);
    const s = isSelected ? 7 : (S.mapScale < 1.2 ? 3 : 5);
    ctx.save();
    if (n.type === 'asteroid') {
      ctx.beginPath();
      ctx.moveTo(px, py - s); ctx.lineTo(px + s, py);
      ctx.lineTo(px, py + s); ctx.lineTo(px - s, py);
      ctx.closePath();
      ctx.fillStyle = isSelected ? pal.accent : (isOnPath ? hexAlpha(pal.accent, 0.7) : hexAlpha(pal.textMuted, 0.55));
    } else if (n.type === 'station') {
      ctx.beginPath();
      ctx.rect(px - s, py - s, s * 2, s * 2);
      ctx.fillStyle = isSelected ? pal.accent : (isOnPath ? hexAlpha(pal.accent, 0.7) : hexAlpha(pal.warn, 0.65));
    } else {
      ctx.beginPath();
      ctx.arc(px, py, s * 0.7, 0, Math.PI * 2);
      ctx.fillStyle = isSelected ? pal.accent : hexAlpha(pal.textMuted, 0.45);
    }
    ctx.fill();
    if (isSelected) { ctx.strokeStyle = pal.accent; ctx.lineWidth = 2; ctx.stroke(); }
    if (isShipHere) drawOrbit(px, py, s);
    drawMapLabel(px, py, s, n.name, isSelected, S.mapScale >= MAP_LABEL_MIN_SCALE);
    ctx.restore();
  }

  // Shortest path overlay
  if (_map.path.length > 1) {
    ctx.save();
    ctx.strokeStyle = hexAlpha(pal.accent, 0.85);
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    let started = false;
    for (const nid of _map.path) {
      const nc = nodeCoords[nid];
      if (!nc) continue;
      const [px, py] = projectCanvas(nc.x, nc.y, nc.z ?? 0);
      if (!started) { ctx.moveTo(px, py); started = true; }
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
    ctx.restore();
  }

  if (shipVisuallyTraveling(S.ship)) {
    const anim = activeTravelAnim(S.ship);
    const fromX = anim?.fromX ?? S.ship.x;
    const fromY = anim?.fromY ?? S.ship.y;
    const fromZ = anim?.fromZ ?? S.ship.z ?? 0;

    // Full path from current node — use server path when available to avoid
    // client Dijkstra tie-breaking divergence. Slice from current_node_id so
    // the path stays correct as the ship advances hop by hop.
    const pathKey = `${S.ship.current_node_id}->${S.ship.destination_node_id}:${S.ship.serverPath?.[0] ?? ''}`;
    if (_map.travelPathKey !== pathKey) {
      _map.travelPathKey = pathKey;
      const sp = S.ship.serverPath;
      const idx = sp ? sp.indexOf(S.ship.current_node_id) : -1;
      _map.travelPath = idx >= 0 ? sp.slice(idx) : [];
    }
    const fullPath = _map.travelPath;

    // Next hop: path[1], or fall back to next_hop_node_id from server
    const nextHopId = fullPath[1] ?? S.ship.next_hop_node_id;
    const nextHopNc = nextHopId ? nodeCoords[nextHopId] : null;
    const hopX = nextHopNc?.x ?? S.ship.dest_x;
    const hopY = nextHopNc?.y ?? S.ship.dest_y;
    const hopZ = nextHopNc?.z ?? S.ship.dest_z ?? 0;

    const [ox, oy] = projectCanvas(fromX, fromY, fromZ);

    // Dashed route: animation position → path[1..n]
    if (fullPath.length > 1) {
      const shipColor = S.player ? playerColor(S.player.id) : pal.accent;
      ctx.save();
      ctx.setLineDash([4, 6]);
      ctx.strokeStyle = hexAlpha(shipColor, 0.6);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(ox, oy);
      for (let i = 1; i < fullPath.length; i++) {
        const nc = nodeCoords[fullPath[i]];
        if (!nc) continue;
        const [px, py] = projectCanvas(nc.x, nc.y, nc.z ?? 0);
        ctx.lineTo(px, py);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Ship marker animates toward next hop only. A stranded (unpowered) ship is
    // frozen at the arc fraction it had reached when it lost power.
    let frac = 0;
    if (S.ship.paused_epoch_seconds) {
      const dep = S.ship.departure_epoch_seconds, arr = S.ship.arrival_epoch_seconds;
      frac = arr > dep ? clamp01((S.ship.paused_epoch_seconds - dep) / (arr - dep)) : 0;
    } else if (anim) {
      frac = clamp01((Date.now() - anim.startMs) / anim.durationMs);
    }
    const [dx, dy] = projectCanvas(hopX, hopY, hopZ);
    const sx = ox + (dx - ox) * frac;
    const sy = oy + (dy - oy) * frac;
    drawShipMarker(ctx, sx, sy, Math.atan2(dy - oy, dx - ox), 7, pal);
  } else if (shipVisuallyArrived(S.ship)) {
    const onNode = [...S.planets, ...(S.otherNodes || [])].some(n => shipAtNode(S.ship, n.node_id ?? n.id));
    if (!onNode) {
      const [sx, sy] = projectCanvas(S.ship.x, S.ship.y, S.ship.z ?? 0);
      const [dx, dy] = projectCanvas(S.ship.dest_x ?? S.ship.x + 1, S.ship.dest_y ?? S.ship.y, S.ship.dest_z ?? S.ship.z ?? 0);
      drawShipMarker(ctx, sx, sy, Math.atan2(dy - sy, dx - sx), 7, pal);
    }
  }
  updateMapOnboardingTarget();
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
          drawMap();
        }
      })
      .catch(() => {});
  }

  const isShipHere = shipAtNode(S.ship, nodeId);
  const isShipDestination = S.ship && !shipVisuallyArrived(S.ship) &&
    Number(S.ship.dest_x) === Number(item.x) &&
    Number(S.ship.dest_y) === Number(item.y) &&
    Number(S.ship.dest_z ?? 0) === Number(item.z ?? 0);
  const addMoveBtn = () => {
    if (S.ship && !isShipHere && !isShipDestination) {
      addBtn('btn-primary', `${rtsIcon('ship')} Move Here`, () => moveShipTo(item), {
        'data-map-action': 'move',
        'data-map-node-id': nodeId,
      });
    }
  };

  if (isPlanet) {
    const planet = item;
    const isOwner = planet.owner_id === S.player?.id;
    info.innerHTML = `
      <div class="row">
        <span class="entity-name planet-title-inline">
          <span class="planet-title-name">${rtsIcon('planet')} ${esc(planet.name)}</span>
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
      if (isShipHere) addBtn('btn-primary', `${rtsIcon('flag')} Colonize planet`, () => { S.currentPlanet = planet; navigate('planet', { planet }); });
      else addMoveBtn();
    }
  } else {
    const typeIcon = item.type === 'asteroid' ? rtsIcon('asteroid') : item.type === 'station' ? rtsIcon('station') : rtsIcon('space');
    info.innerHTML = `
      <div class="row"><span class="label">${typeIcon} ${esc(item.name)}</span><span class="chip">${item.type}</span></div>
    `;
    addMoveBtn();
  }
  updateMapOnboardingTarget();
  document.dispatchEvent(new CustomEvent('map:rendered'));
}

async function moveShipTo(dest) {
  if (!S.ship) return;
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
    S.travelAnim = createTravelAnim(S.ship, result.eta_seconds);
    const label = dest.name || 'selected node';
    const hopsLabel = result.hops > 1 ? ` (${fmtNumber(result.hops)} hops)` : '';
    showTopAlert('ok', `Traveling to ${label} - ETA: ${eta(result.total_eta_seconds)}${hopsLabel}`);
    _map.selected = null;
    drawMap();
    updateMapInfo(null);
    // Keep scripted onboarding on Beat 3 while traveling; arrival completes it.
    refreshMissionObjective().catch(() => {});
  });
}

onSSEEvent('planet', (data) => {
  if (data.node_id !== undefined) {
    _map.nodeOwnerMap[data.node_id] = data.owner_id ?? null;
    if (S.route === 'map') drawMap();
  }
});
onSSEEvent('galaxy_updated', () => reloadMapData().catch(() => {}));
onSSEEvent('foreign_ship', () => {
  if (S.route === 'map' && !shipVisuallyTraveling(S.ship)) {
    refreshMapStanceLabel();
    refreshMapSensors().catch(() => {});
  }
});

export { moveShipTo, reloadMapData, drawMap, _map };
