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

function sortedMapNodeHits(mx, my, radii) {
  if (!_map.proj) return [];
  const out = [];
  for (const item of [...S.planets, ...(S.otherNodes || [])]) {
    const nodeId = item.node_id ?? item.id;
    const nc = _map.nodeCoords[nodeId];
    if (!nc) continue;
    const [px, py] = projectCanvas(nc.x, nc.y, nc.z ?? 0);
    const d = Math.hypot(mx - px, my - py);
    if (d <= radii.planetPick) {
      out.push({
        type: item.node_id !== undefined ? 'planet' : 'node',
        item,
        d,
        direct: d <= radii.planetDirect,
      });
    }
  }
  return out.sort((a, b) => a.d - b.d);
}

function sortedMapShipHits(mx, my, radii) {
  return (_map.shipHits || [])
    .map(h => ({ type: 'ship', kind: h.kind, ship: h.ship, d: Math.hypot(mx - h.x, my - h.y), direct: Math.hypot(mx - h.x, my - h.y) <= radii.shipDirect }))
    .filter(h => h.d <= radii.shipPick)
    .sort((a, b) => a.d - b.d);
}

function sortedMapClusterHits(mx, my, radii) {
  return (_map.shipClusterHits || [])
    .map(h => ({ ...h, d: Math.hypot(mx - h.x, my - h.y) }))
    .filter(h => h.d <= Math.max(radii.clusterPick, h.r || 0))
    .sort((a, b) => a.d - b.d);
}

function handleMapPick(mx, my) {
  const radii = mapPickRadii();
  const clusterHits = sortedMapClusterHits(mx, my, radii);
  const nodeHits = sortedMapNodeHits(mx, my, radii);
  const shipHits = sortedMapShipHits(mx, my, radii);

  if (clusterHits.length) {
    const cluster = clusterHits[0];
    const node = findMapNodeById(cluster.node_id);
    const targets = [
      ...(node ? [{ type: node.node_id !== undefined ? 'planet' : 'node', item: node }] : []),
      ...(cluster.ships || []).map(ship => ({ type: 'ship', kind: 'visible', ship })),
      ...shipHits,
    ];
    openMapSelectionPicker(mx, my, targets);
    return;
  }

  const directNodes = nodeHits.filter(h => h.direct);
  const directShips = shipHits.filter(h => h.direct);

  if (directNodes.length === 1 && directShips.length === 0) { selectMapItem(directNodes[0].item); return; }
  if (directShips.length === 1 && directNodes.length === 0) { selectMapShip(directShips[0].ship, directShips[0].kind); return; }

  const ambiguous = directNodes.length > 1 || directShips.length > 1
    || (directNodes.length && directShips.length)
    || (nodeHits.length && shipHits.length)
    || shipHits.length > 1;

  if (ambiguous) {
    openMapSelectionPicker(mx, my, [...directNodes, ...nodeHits, ...directShips, ...shipHits]);
    return;
  }

  if (nodeHits.length) { selectMapItem(nodeHits[0].item); return; }
  if (shipHits.length) { selectMapShip(shipHits[0].ship, shipHits[0].kind); return; }

  closeMapSelectionPicker();
  selectMapItem(null);
}

function selectMapItem(item) {
  closeMapSelectionPicker();
  _map.selected = item || null;
  updateMapInfo(_map.selected);
  // Center from the layout (keyed by node id), not from the item's mirrored x/y which
  // may be missing on a stale object — a NaN camera offset would blank the map.
  const c = item && _map.proj ? _map.nodeCoords[item.node_id ?? item.id] : null;
  if (c) centerOn(c.x, c.y);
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

// Screen: Map
// ── Flag-gated three.js map (Step 5) ─────────────────────────────────────────
// Off by default; the live Leaflet map is unchanged. Turn it on with ?three=1 in the URL (or
// localStorage three_map=1) and reopen the map; ?three=0 turns it back off.
function useThreeMap() {
  return true;   // three.js is now the only map; Leaflet is removed (its dead code is pruned separately)
}
(function () {
  try {
    const p = new URLSearchParams(location.search).get('three');
    if (p === '1') localStorage.setItem('three_map', '1');
    else if (p === '0') localStorage.removeItem('three_map');
  } catch (_) { /* storage blocked */ }
})();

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
  _map.lmap = null;     // no Leaflet on this path; proj-dependent helpers self-guard on _map.proj
  _map.proj = null;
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

register('map', async () => {
  if (useThreeMap()) { await renderThreeMap(); return; }
  main().innerHTML = `
    <div id="map-screen">
      <canvas id="map-starfield" class="map-starfield"></canvas>
      <div id="map-leaflet" class="map-leaflet"></div>
      <canvas id="map-ships" class="map-ships"></canvas>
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
  _map.camMoving = false;
  _map.starfieldKey = null;

  // The map screen's DOM is rebuilt on every entry, so tear down the previous Leaflet instance
  // (its container is gone) before binding a fresh one to the new #map-leaflet element.
  if (_map.lmap) { try { _map.lmap.remove(); } catch (_) { /* already detached */ } _map.lmap = null; _map.graphLayer = null; }
  const map = _map.lmap = initLeafletMap(el('map-leaflet'));
  map.setView([0, 0], 0);          // placeholder view so projection works before framing
  applyZoomLimits();               // translate MAP_MIN/MAX_SCALE into Leaflet zoom bounds
  _map.graphLayer = new GraphLayer();
  _map.graphLayer.addTo(map);

  map.on('movestart zoomstart', () => { _map.camMoving = true; });
  map.on('moveend zoomend', () => {
    _map.camMoving = false;
    syncScaleMirror();   // refresh the S.mapScale mirror that gates labels/dot sizes
    drawShipsFrame();    // settle the ship overlay at the new camera (static layer redraws itself)
  });
  map.on('click', e => handleMapPick(e.containerPoint.x, e.containerPoint.y));

  // Recompute zoom limits + starfield and repaint when the viewport changes (rotation, keyboard).
  if (_map.resizeHandler) window.removeEventListener('resize', _map.resizeHandler);
  _map.resizeHandler = () => {
    if (!_map.lmap || !el('map-leaflet')) return;
    _map.lmap.invalidateSize();
    applyZoomLimits();
    _map.starfieldKey = null;
    drawMap();
  };
  window.addEventListener('resize', _map.resizeHandler);

  // Lock the camera during the scripted onboarding (the old applyZoom early-returned while it ran).
  _map.interactiveState = onboardingIsComplete();
  setMapInteractive(_map.interactiveState);

  const onboardingPlanet = mapOnboardingPlanet();
  // Restore the camera saved on the last exit so switching to another view and back keeps
  // pan/zoom, instead of snapping to the ship. Skipped during onboarding (camera is locked)
  // and absent on a fresh page load (S is in-memory), where the initial fit still runs.
  const savedCamera = (!onboardingPlanet && onboardingIsComplete()) ? S.mapCamera : null;
  if (savedCamera && savedCamera.center) {
    map.setView(savedCamera.center, savedCamera.zoom, { animate: false });
  } else if (onboardingPlanet) {
    // Tutorial map shows only the capital and the colony; the default zoom would
    // stretch those two nodes to opposite edges, making the colony look far away.
    // Frame both together with margin so it reads as a short hop from home.
    fitTutorialMapView();
  } else {
    // Center on the player's ship at a readable zoom so they can find themselves even
    // in a galaxy of thousands of nodes (falls back to the whole-galaxy fit).
    fitPlayerView();
  }
  syncScaleMirror();
  drawMap();

  if (_map.animFrame) cancelAnimationFrame(_map.animFrame);
  (function loop() {
    if (!el('map-leaflet')) {
      _map.animFrame = null;
      // The map is gone: we've left the screen. Remember the camera so returning restores the last
      // view. Not during onboarding, where the framing is locked.
      if (onboardingIsComplete() && _map.lmap) {
        S.mapCamera = { center: _map.lmap.getCenter(), zoom: _map.lmap.getZoom() };
      }
      return;
    }
    const now = Date.now();
    // Keep the gesture lock in sync with onboarding progress (it can complete while the map is open).
    const interactive = onboardingIsComplete();
    if (interactive !== _map.interactiveState) { _map.interactiveState = interactive; setMapInteractive(interactive); }
    // Redraw only when something changed (dirty) or is in motion. An explicit change draws the full
    // map immediately so interaction stays snappy; pure animation (orbit/travel/foreign ships) only
    // repaints the cheap ship overlay, throttled below 60fps so an idle galaxy doesn't peg the CPU.
    if (_map.dirty) {
      _map.dirty = false;
      _map.lastDrawAt = now;
      drawMap();
    } else if (mapAnimating() && now - _map.lastDrawAt >= MAP_ANIM_FRAME_MS) {
      _map.lastDrawAt = now;
      drawShipsFrame();
    }
    updateMapEtaOverlay();
    positionMapRecenterBtn();
    if (S.ship && S.ship.arrival_epoch_seconds > 0 && !S.ship.paused_epoch_seconds &&
        (travelAnimComplete(S.ship) || serverNowEpoch() >= S.ship.arrival_epoch_seconds) &&
        !_map.shipArrivalRefreshing) {
      _map.shipArrivalRefreshing = true;
      const previousShip = S.ship;
      refreshShipHop(previousShip)
        .then(async () => {
          _map.dirty = true;
          drawMap();
          updateMapInfo(_map.selected);
          refreshMapSensors().catch(() => {});
          await refreshMissionObjective().catch(() => null);
        })
        .finally(() => { _map.shipArrivalRefreshing = false; });
    }
    if (now - _map.visibleShipsFetchedAt >= MAP_VISIBLE_SHIPS_INTERVAL_MS) {
      refreshVisibleShips();
    }
    _map.animFrame = requestAnimationFrame(loop);
  })();

  initMapPanelSwipe();
  initMapSensors();
  const recenterBtn = el('map-recenter-btn');
  if (recenterBtn) recenterBtn.onclick = () => centerMapOnShip();
  positionMapRecenterBtn();
  updateMapEtaOverlay();
  document.dispatchEvent(new CustomEvent('map:rendered'));

  if (_map.pickerOutsideHandler) {
    document.removeEventListener('pointerdown', _map.pickerOutsideHandler, true);
  }
  _map.pickerOutsideHandler = e => {
    const picker = el('map-selection-picker');
    if (!picker || picker.classList.contains('is-hidden')) return;
    if (picker.contains(e.target)) return;
    closeMapSelectionPicker();
  };
  document.addEventListener('pointerdown', _map.pickerOutsideHandler, true);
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
  if (S.route === 'map') drawMap();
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

// The galaxy layout has no geographic coordinates, so the Leaflet map uses L.CRS.Simple and we map
// a layout point (x, y) to L.latLng(-y, x): with CRS.Simple the pixel for latLng(lat,lng) is
// (2^zoom·lng, -2^zoom·lat), so this yields pixels (2^zoom·x, 2^zoom·y) — a y-down plane identical
// in orientation to the old canvas. 2^zoom is therefore the px-per-game-unit at the current zoom.
function gameToLatLng(gx, gy) {
  return L.latLng(-gy, gx);
}

// Screen (container-pixel) position of a game coordinate, via the live Leaflet transform — the
// drop-in replacement for the old projectCanvas, so the draw code keeps the same call shape. The
// optional z arg is ignored (the layout is 2D). Returns [x, y] in CSS pixels.
function projectCanvas(gx, gy) {
  const map = _map.lmap;
  if (!map) return [0, 0];
  const p = map.latLngToContainerPoint(gameToLatLng(gx, gy));
  return [p.x, p.y];
}

// Geometry descriptor used by the camera/framing helpers and as the "map is ready" guard the rest
// of the module checks (the old _map.proj). `u` is the px-per-game-unit at the whole-galaxy fit —
// the unit in which the old S.mapScale was expressed — recomputed from the current viewport width.
function refreshProj() {
  const map = _map.lmap;
  if (!map || !_map.bounds) { _map.proj = null; return; }
  const size = map.getSize();
  const { minX, rangeX, minY, rangeY } = _map.bounds;
  const pad = 42;
  const span = Math.max(rangeX, rangeY) || 1;
  const u = (Math.max(1, size.x) - pad * 2) / span;
  _map.proj = { minX, rangeX, minY, rangeY, W: size.x, H: size.y, pad, u: u > 0 ? u : 1 };
}

// Effective old-canvas "scale" mirrored from the Leaflet zoom: 2^zoom is the px-per-game-unit, and
// dividing by `u` (px-per-unit at the whole-galaxy fit) reproduces the old S.mapScale exactly, so
// every zoom-gating threshold (label/dot sizes, edge batching cutover) keeps behaving identically.
function effectiveScaleFromZoom(zoom) {
  if (!_map.proj) refreshProj();
  const u = _map.proj ? _map.proj.u : 1;
  return Math.pow(2, zoom) / u;
}

function syncScaleMirror() {
  if (_map.lmap) S.mapScale = effectiveScaleFromZoom(_map.lmap.getZoom());
}

// Inverse of effectiveScaleFromZoom: the Leaflet zoom that yields a given old-canvas scale.
function zoomForScale(scale) {
  if (!_map.proj) refreshProj();
  const u = _map.proj ? _map.proj.u : 1;
  return Math.log2(Math.max(1e-6, scale * u));
}

function clampZoom(z) {
  const map = _map.lmap;
  if (!map) return z;
  return Math.max(map.getMinZoom(), Math.min(map.getMaxZoom(), z));
}

// Translate the old MAP_MIN_SCALE/MAP_MAX_SCALE bounds (relative to the whole-galaxy fit) into
// Leaflet zoom limits. Recomputed whenever the viewport changes, since `u` depends on width.
function applyZoomLimits() {
  refreshProj();
  const map = _map.lmap;
  if (!map || !_map.proj) return;
  const u = _map.proj.u;
  map.setMinZoom(Math.log2(Math.max(1e-6, MAP_MIN_SCALE * u)));
  map.setMaxZoom(Math.log2(Math.max(1e-6, MAP_MAX_SCALE * u)));
}

function panelHeight() {
  const panelEl = el('map-panel');
  return (panelEl && !panelEl.classList.contains('is-empty')) ? panelEl.scrollHeight : 0;
}

// Frame a game point at the horizontal center and just above the bottom panel (matching the old
// centerOn's panel-aware vertical placement), optionally also setting the zoom from an old-canvas
// scale. `animate` false snaps (used by the initial framing); true eases (the recenter button).
function frameGame(gx, gy, scale, animate) {
  const map = _map.lmap;
  if (!map) return;
  const z = scale != null ? clampZoom(zoomForScale(scale)) : map.getZoom();
  const panelH = panelHeight();
  // Shifting the center down by panelH/2 px lifts the point above the panel, just like the old
  // centerOn placed it at (H - panelH) / 2.
  const centerPix = map.project(gameToLatLng(gx, gy), z).add(L.point(0, panelH / 2));
  map.setView(map.unproject(centerPix, z), z, { animate: !!animate });
}

// Pan (keeping the current zoom) to re-center on a game point.
function centerOn(gameX, gameY) {
  frameGame(gameX, gameY, null, true);
}

// Tutorial framing: pick a zoom that fits the visible nodes (capital + colony) with
// margin and center on their midpoint, so they read as close together rather than
// stretched edge-to-edge by the default zoom. Travel time is unaffected (edge weight).
function fitTutorialMapView() {
  refreshProj();
  if (!_map.lmap || !_map.bounds || !_map.proj) return;
  const { minX, rangeX, minY, rangeY } = _map.bounds;
  const u = _map.proj.u;
  const dx = (rangeX * u), dy = (rangeY * u);
  const availW = _map.proj.W * 0.55;
  const availH = Math.max(80, _map.proj.H - panelHeight()) * 0.55;
  let scale = Math.min(dx > 1 ? availW / dx : Infinity, dy > 1 ? availH / dy : Infinity);
  if (!isFinite(scale) || scale <= 0) scale = MAP_INITIAL_SCALE;
  scale = Math.min(scale, MAP_INITIAL_SCALE);
  frameGame(minX + rangeX / 2, minY + rangeY / 2, scale, false);
}

// Fit the whole galaxy into the viewport and center on it. Used on map open so the
// graph is always fully visible regardless of how large the layout's coordinate range
// is (the layout has no fixed bounds), then the player can zoom/pan from there.
function fitMapView() {
  refreshProj();
  if (!_map.lmap || !_map.bounds || !_map.proj) return;
  const { minX, rangeX, minY, rangeY } = _map.bounds;
  const u = _map.proj.u;
  const dx = (rangeX * u) || 1, dy = (rangeY * u) || 1;
  const availW = _map.proj.W * 0.9;
  const availH = Math.max(80, _map.proj.H - panelHeight()) * 0.9;
  let scale = Math.min(availW / dx, availH / dy);
  if (!isFinite(scale) || scale <= 0) scale = MAP_INITIAL_SCALE;
  scale = Math.max(MAP_MIN_SCALE, Math.min(scale, MAP_MAX_SCALE));
  frameGame(minX + rangeX / 2, minY + rangeY / 2, scale, false);
}

// The player's ship position in layout space: its current node if known, else its mirrored
// position while traveling. Null when there's no ship or no layout for its node yet.
function shipFocus() {
  if (!S.ship) return null;
  if (S.ship.current_node_id && _map.nodeCoords[S.ship.current_node_id]) {
    return _map.nodeCoords[S.ship.current_node_id];
  }
  if (Number.isFinite(S.ship.x) && Number.isFinite(S.ship.y)) {
    return { x: S.ship.x, y: S.ship.y };
  }
  return null;
}

// Open the map centered on the player's ship at maximum zoom, falling back to the capital, then to
// the whole-galaxy fit. In a large galaxy, fitting the whole thing leaves the player an unfindable
// speck; this drops them at home with their neighbourhood in view.
function fitPlayerView() {
  refreshProj();
  if (!_map.lmap || !_map.bounds) return;
  let focus = shipFocus();
  if (!focus) {
    const capital = S.planets.find(p => p.is_capital && p.owner_id === S.player?.id);
    focus = capital ? _map.nodeCoords[capital.node_id] : null;
  }
  if (!focus) { fitMapView(); return; }
  frameGame(focus.x, focus.y, MAP_MAX_SCALE, false);
}

// Pan (keeping the current zoom) to re-center on the player's ship. Backs the bottom-right
// recenter button.
function centerMapOnShip() {
  if (!_map.lmap) return;
  const focus = shipFocus();
  if (!focus) { showTopAlert('info', 'No ship to center on.'); return; }
  centerOn(focus.x, focus.y);
}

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

// Enable/disable Leaflet's pan/zoom gestures. During the scripted onboarding the camera framing is
// locked (the old applyZoom early-returned), so gestures are disabled; programmatic framing via
// setView is unaffected.
function setMapInteractive(enabled) {
  const map = _map.lmap;
  if (!map) return;
  for (const h of ['dragging', 'scrollWheelZoom', 'touchZoom', 'boxZoom', 'keyboard']) {
    if (map[h]) enabled ? map[h].enable() : map[h].disable();
  }
}

// Create the Leaflet map over the given container. L.CRS.Simple + continuous zoom (zoomSnap 0);
// zoom/fade/inertia animations are off to match the old instant wheel-zoom and glide-free drag, and
// to avoid per-frame canvas zoom-transform math (pinch still scales the whole pane live). Min/max
// zoom are applied by the caller via applyZoomLimits once the layout bounds are known.
function initLeafletMap(container) {
  return L.map(container, {
    crs: L.CRS.Simple,
    zoomControl: false,
    attributionControl: false,
    zoomSnap: 0,
    zoomDelta: 0.4,
    wheelPxPerZoomLevel: 120,
    wheelDebounceTime: 20,
    zoomAnimation: false,
    fadeAnimation: false,
    inertia: false,
    doubleClickZoom: false,
  });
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

// Caption with a ship's name, drawn centered at (px, py) under its marker so ships are easy to
// pick out on a crowded map. Matches drawMapLabel's font and is tinted in the ship's color
// (defaults to the player's own color). No-op for unnamed ships (anonymous 'contact' blips).
function drawShipNameLabel(ctx, px, py, name, pal, color = null) {
  if (!name) return;
  ctx.save();
  ctx.fillStyle = color || (S.player ? playerColor(S.player.id) : pal.textBright);
  ctx.font = `9px ${pal.mono}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillText(name, px, py);
  ctx.restore();
}

// Selection ring around a tapped ship marker, matching the planet selection ring (player color,
// 2px). Drawn at the marker's live position so it tracks the ship as it orbits/travels.
function drawShipSelectionRing(ctx, x, y, pal) {
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, 11, 0, Math.PI * 2);
  ctx.strokeStyle = S.player ? playerColor(S.player.id) : pal.accent;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();
}

function drawShipClusterBadge(ctx, x, y, count, pal) {
  const label = `🚀×${fmtNumber(count)}`;
  ctx.save();
  ctx.font = `bold 10px ${pal.mono}`;
  const w = Math.ceil(ctx.measureText(label).width) + 12;
  const h = 19;
  const left = x - w / 2;
  const top = y - h / 2;
  ctx.fillStyle = 'rgba(3,8,10,.92)';
  ctx.strokeStyle = hexAlpha(pal.accent, 0.72);
  ctx.lineWidth = 1;
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(left, top, w, h, 4);
  else ctx.rect(left, top, w, h);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = pal.textBright;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, x, y + 0.5);
  ctx.restore();
}

function stationaryVisibleShipGroups(ships, nodeCoords) {
  const groups = new Map();
  const traveling = [];
  for (const m of ships || []) {
    const cur = nodeCoords[m.current_node_id];
    if (!cur) continue;
    const next = (m.arrival_epoch_seconds > 0 && m.next_hop_node_id != null) ? nodeCoords[m.next_hop_node_id] : null;
    if (next) { traveling.push({ ship: m, cur, next }); continue; }
    const key = String(m.current_node_id);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(m);
  }
  return { groups, traveling };
}

// Draw markers for other players' detectable ships. 'intel' ships use their owner's color;
// 'contact' ships are anonymous neutral blips. Travelling ships interpolate along their current
// hop from the server's epochs (no route line is drawn).
function drawVisibleShips(ctx, pal, nodeCoords, project) {
  const ships = S.mapVisibleShips;
  if (!ships || !ships.length) return;
  const { groups, traveling } = stationaryVisibleShipGroups(ships, nodeCoords);
  // Human-player ships are labeled at any zoom (like our own ship, drawn elsewhere); NPC ships
  // (negative owner id) follow the planet/node name gate (MAP_NAME_MIN_SCALE) to keep the overview
  // uncluttered. Unidentified 'contact' blips carry no name, so drawShipNameLabel no-ops regardless.
  const showShipName = (m) => !(m.owner_id != null && m.owner_id < 0) || S.mapScale >= MAP_NAME_MIN_SCALE;

  for (const { ship: m, cur, next } of traveling) {
    const color = (m.tier === 'intel' && m.owner_id != null) ? playerColor(m.owner_id) : pal.textMuted;
    const dep = m.departure_epoch_seconds, arr = m.arrival_epoch_seconds;
    let frac;
    if (m.paused_epoch_seconds) {
      frac = arr > dep ? clamp01((m.paused_epoch_seconds - dep) / (arr - dep)) : 0;
    } else {
      frac = arr > dep ? clamp01((serverNowEpoch() - dep) / (arr - dep)) : 1;
    }
    const [ox, oy] = project(cur.x, cur.y);
    const [dx, dy] = project(next.x, next.y);
    const mx = ox + (dx - ox) * frac;
    const my = oy + (dy - oy) * frac;
    drawShipMarker(ctx, mx, my, Math.atan2(dy - oy, dx - ox), 6, pal, color);
    if (showShipName(m)) drawShipNameLabel(ctx, mx, my + 11, m.name, pal, color);
    _map.shipHits.push({ x: mx, y: my, r: MAP_SHIP_HIT_RADIUS, kind: 'visible', ship: m });
  }

  for (const [nodeId, group] of groups) {
    const cur = nodeCoords[nodeId];
    if (!cur) continue;
    const [px, py] = project(cur.x, cur.y);
    const r = (S.mapScale < 1.2 ? 3.5 : 5) + 7;

    if (group.length >= MAP_SHIP_CLUSTER_MIN) {
      const angle = (Date.now() / 1200 + (Number(nodeId) % 12) * (Math.PI / 6)) % (Math.PI * 2);
      const mx = px + Math.cos(angle) * r;
      const my = py + Math.sin(angle) * r;
      drawShipClusterBadge(ctx, mx, my, group.length, pal);
      _map.shipClusterHits.push({ x: mx, y: my, r: 24, node_id: Number(nodeId), ships: group });
      for (const m of group) {
        _map.shipHits.push({ x: mx, y: my, r: MAP_SHIP_HIT_RADIUS, kind: 'visible', ship: m });
      }
      continue;
    }

    for (let i = 0; i < group.length; i++) {
      const m = group[i];
      const color = (m.tier === 'intel' && m.owner_id != null) ? playerColor(m.owner_id) : pal.textMuted;
      // Orbiting/stationary: keep the same ship orientation as before, with a per-id phase
      // offset so co-orbiting ships do not stack on top of each other.
      const angle = (Date.now() / 1200 + (m.id % 12) * (Math.PI / 6)) % (Math.PI * 2);
      const mx = px + Math.cos(angle) * r;
      const my = py + Math.sin(angle) * r;
      drawShipMarker(ctx, mx, my, angle + Math.PI / 2, 5, pal, color);
      if (showShipName(m)) drawShipNameLabel(ctx, mx, my + 10, m.name, pal, color);
      _map.shipHits.push({ x: mx, y: my, r: MAP_SHIP_HIT_RADIUS, kind: 'visible', ship: m });
    }
  }
}

// True while something on the map is moving and needs a fresh ship-layer frame even without an
// explicit change: Leaflet animating a pan/zoom, our own ship (orbiting when docked or
// interpolating in transit), or any detectable foreign ship (they orbit/travel every frame).
function mapAnimating() {
  if (!_map.lmap) return false;
  if (_map.camMoving) return true;
  if (S.ship && (shipVisuallyTraveling(S.ship) || shipVisuallyArrived(S.ship))) return true;
  if (S.mapVisibleShips && S.mapVisibleShips.length) return true;
  return false;
}

// Custom Leaflet layer hosting the static galaxy graph (edges + planets + nodes + path) on its own
// canvas inside the map's overlay pane. Leaflet CSS-translates the pane during a pan, so the graph
// tracks the drag with NO redraw; it reprojects and repaints only on zoom/move-end (and on explicit
// redraw() for selection/path/owner/data changes). This is the core performance win over the old
// full-canvas per-frame redraw.
// Dead since the three.js cutover (Leaflet is no longer loaded); guarded so module import doesn't
// throw without the L global. Pruned with the rest of the Leaflet path.
const GraphLayer = (typeof L !== 'undefined' && L.Layer) ? L.Layer.extend({
  onAdd(map) {
    this._map = map;
    const canvas = this._canvas = L.DomUtil.create('canvas', '');
    canvas.style.position = 'absolute';
    canvas.style.top = '0';
    canvas.style.left = '0';
    canvas.style.pointerEvents = 'none';
    map.getPanes().overlayPane.appendChild(canvas);
    map.on('moveend zoomend resize viewreset', this._reset, this);
    this._reset();
    return this;
  },
  onRemove(map) {
    map.off('moveend zoomend resize viewreset', this._reset, this);
    L.DomUtil.remove(this._canvas);
    this._canvas = null;
    return this;
  },
  redraw() { if (this._canvas) this._reset(); },
  _reset() {
    const map = this._map;
    if (!map || !this._canvas) return;
    const canvas = this._canvas;
    const size = map.getSize();
    const dpr = window.devicePixelRatio || 1;
    const bw = Math.round(size.x * dpr), bh = Math.round(size.y * dpr);
    if (canvas.width !== bw || canvas.height !== bh) { canvas.width = bw; canvas.height = bh; }
    canvas.style.width = `${size.x}px`;
    canvas.style.height = `${size.y}px`;
    // Pin the canvas at the current container top-left (in layer space) so drawing in container
    // pixels (via projectCanvas) lands correctly; Leaflet then translates the whole pane on pan.
    L.DomUtil.setPosition(canvas, map.containerPointToLayerPoint([0, 0]));
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.x, size.y);
    drawStatic(ctx, _map.palette || mapPalette());
  },
}) : null;

// Public redraw entry: repaints the (screen-space) starfield if the viewport changed, the static
// graph layer, and the ship overlay. Discrete callers (selection, path load, SSE, reload) use this;
// the animation loop drives the ship overlay alone via drawShipsFrame().
function drawMap() {
  if (!_map.lmap) return;
  drawStarfield();
  if (_map.graphLayer) _map.graphLayer.redraw();
  drawShipsFrame();
}

// Faint deterministic starfield, screen-space (it does NOT pan/zoom — same as the old canvas), on
// its own backdrop canvas behind Leaflet. Repainted only when the viewport size changes.
function drawStarfield() {
  const canvas = el('map-starfield');
  if (!canvas) return;
  const map = _map.lmap;
  // Leaflet path uses the map size; the three.js path (no lmap) falls back to the viewport.
  const W = map ? map.getSize().x : (canvas.clientWidth || window.innerWidth);
  const H = map ? map.getSize().y : (canvas.clientHeight || window.innerHeight);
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

// Static graph: edges, planets, non-planet nodes, and the shortest-path overlay. Drawn on the
// GraphLayer canvas; reprojected only on zoom/move-end. Everything off-screen is culled (the old
// renderer drew the whole galaxy every frame regardless of the viewport).
function drawStatic(ctx, pal) {
  const map = _map.lmap;
  if (!map) return;
  if (!S.planets.length || !_map.bounds) return;
  const size = map.getSize();
  const W = size.x, H = size.y;
  const inView = (x, y, m) => x >= -m && x <= W + m && y >= -m && y <= H + m;

  const nodeCoords = _map.nodeCoords;

  // Graph edges. In the overview they're drawn as one faint batched path (cheap, even with
  // thousands of edges) so the galaxy reads as connected chains instead of loose dots.
  // Zoomed in past the label threshold, each link is drawn individually with owner tint.
  if (S.edges.length) {
    ctx.save();
    ctx.lineWidth = 1;
    if (S.mapScale < MAP_LABEL_MIN_SCALE) {
      // Overview: unowned/mixed-owner edges collapse into one faint white batched path
      // (cheap, even with thousands of edges), matching the GAIA_COLOR of unclaimed planets.
      // Owned edges (both endpoints same owner) are a small subset, so they're stroked
      // individually on top in the player's color, keeping each territory readable at every zoom.
      const ownedEdges = [];
      ctx.strokeStyle = hexAlpha(GAIA_COLOR, 0.07);
      ctx.beginPath();
      for (const e of S.edges) {
        const a = _map.nodeCoords[e.a_id], b = _map.nodeCoords[e.b_id];
        if (!a || !b) continue;
        const ownerA = _map.nodeOwnerMap?.[e.a_id];
        const ownerB = _map.nodeOwnerMap?.[e.b_id];
        if (ownerA && ownerA === ownerB) { ownedEdges.push(e); continue; }
        const [ax, ay] = projectCanvas(a.x, a.y);
        const [bx, by] = projectCanvas(b.x, b.y);
        if (!inView(ax, ay, 40) && !inView(bx, by, 40)) continue;
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
      }
      ctx.stroke();
      for (const e of ownedEdges) {
        const a = _map.nodeCoords[e.a_id], b = _map.nodeCoords[e.b_id];
        const [ax, ay] = projectCanvas(a.x, a.y);
        const [bx, by] = projectCanvas(b.x, b.y);
        if (!inView(ax, ay, 40) && !inView(bx, by, 40)) continue;
        ctx.strokeStyle = hexAlpha(playerColor(_map.nodeOwnerMap[e.a_id]), 0.45);
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.stroke();
      }
    } else {
      for (const e of S.edges) {
        const a = _map.nodeCoords[e.a_id], b = _map.nodeCoords[e.b_id];
        if (!a || !b) continue;
        const [ax, ay] = projectCanvas(a.x, a.y);
        const [bx, by] = projectCanvas(b.x, b.y);
        if (!inView(ax, ay, 40) && !inView(bx, by, 40)) continue;
        const ownerA = _map.nodeOwnerMap?.[e.a_id];
        const ownerB = _map.nodeOwnerMap?.[e.b_id];
        ctx.strokeStyle = (ownerA && ownerA === ownerB)
          ? hexAlpha(playerColor(ownerA), 0.45)
          : hexAlpha(GAIA_COLOR, 0.07);
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  const pathNodeSet = new Set(_map.path.length > 1 ? _map.path : []);
  const selectedNodeId = (_map.selected && !_map.selected.__shipKind) ? (_map.selected.node_id ?? _map.selected.id) : null;
  // The route preview and its on-path highlights use the player's own color (the animated travel
  // route already does), so the route reads as "yours" and the accent hue stays free for players.
  const routeColor = S.player ? playerColor(S.player.id) : pal.accent;

  const drawMapLabel = (px, py, r, name, isSelected, showAlways, bold = false, color = null) => {
    if (!isSelected && !showAlways) return;
    ctx.fillStyle = color || ((isSelected || bold) ? pal.textBright : pal.textMuted);
    ctx.font = `${bold ? 'bold ' : ''}${isSelected ? 10 : 9}px ${pal.mono}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(name, px, py + r + 4);
    ctx.textAlign = 'start';
    ctx.textBaseline = 'alphabetic';
  };

  S.planets.forEach(p => {
    // Neutral (unclaimed, unowned) planets are drawn too — in the white GAIA_COLOR — so players
    // can find and claim them; owned planets use their owner's color below.
    const nc = _map.nodeCoords[p.node_id];
    if (!nc) return;
    const [px, py] = projectCanvas(nc.x, nc.y);
    if (!inView(px, py, 64)) return;
    const isSelected = selectedNodeId === p.node_id;
    const isShipHere = shipAtNode(S.ship, p.node_id);
    const isOwned = p.owner_id === S.player?.id;
    const isOnPath = pathNodeSet.has(p.node_id);
    const r = isSelected ? 8 : (S.mapScale < 1.2 ? 3.5 : 5);

    if (isOnPath && !isSelected) {
      // Route-color halo on the intermediate path nodes only. The selected destination gets the
      // color on its inner selection ring instead (below), not an outer halo.
      ctx.beginPath();
      ctx.arc(px, py, r + 5, 0, Math.PI * 2);
      ctx.strokeStyle = hexAlpha(routeColor, 0.55);
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    // Your SELECTED planet is hollow (empty inside); the selection ring below outlines it in your
    // color. Unselected, your planets stay filled like everyone else's.
    const hollow = isOwned && isSelected;
    const dotColor = (isOnPath && !isSelected) ? hexAlpha(routeColor, 0.85)
      : isOwned ? playerColor(S.player.id)
      : (p.owner_id ? playerColor(p.owner_id) : GAIA_COLOR);
    ctx.beginPath();
    ctx.arc(px, py, r, 0, Math.PI * 2);
    if (hollow) { ctx.strokeStyle = dotColor; ctx.lineWidth = 2; ctx.stroke(); }
    else { ctx.fillStyle = dotColor; ctx.fill(); }

    if (isSelected) {
      ctx.beginPath();
      ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.strokeStyle = routeColor;
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    const showLabel = isSelected || ((isOwned || isShipHere || p.is_capital) && S.mapScale >= 1.3) || S.mapScale >= MAP_NAME_MIN_SCALE;
    drawMapLabel(px, py, r, p.name, isSelected, showLabel, p.is_capital, p.owner_id ? playerColor(p.owner_id) : null);
  });

  // Non-planet nodes
  for (const n of (S.otherNodes || [])) {
    const nc = _map.nodeCoords[n.id];
    if (!nc) continue;
    const [px, py] = projectCanvas(nc.x, nc.y);
    if (!inView(px, py, 64)) continue;
    const isSelected = selectedNodeId === n.id;
    const s = isSelected ? 7 : (S.mapScale < 1.2 ? 3 : 5);
    ctx.save();
    ctx.beginPath();
    ctx.arc(px, py, s * 0.7, 0, Math.PI * 2);
    ctx.fillStyle = isSelected ? pal.accent : hexAlpha(pal.textMuted, 0.45);
    ctx.fill();
    if (isSelected) { ctx.strokeStyle = routeColor; ctx.lineWidth = 2; ctx.stroke(); }
    drawMapLabel(px, py, s, n.name, isSelected, S.mapScale >= MAP_NAME_MIN_SCALE);
    ctx.restore();
  }

  // Shortest path overlay
  if (_map.path.length > 1) {
    ctx.save();
    ctx.strokeStyle = hexAlpha(routeColor, 0.85);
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
}

// Resize/clear the screen-space ship overlay and paint the dynamic layer (foreign + own ships)
// every animation frame. Cheap (a handful of ships); projects via the live Leaflet transform so the
// markers track pan/zoom. Also repositions the onboarding DOM marker each frame so it stays glued.
function drawShipsFrame() {
  const canvas = el('map-ships');
  const map = _map.lmap;
  if (!canvas || !map) return;
  const size = map.getSize();
  const W = size.x, H = size.y;
  const dpr = window.devicePixelRatio || 1;
  const bw = Math.round(W * dpr), bh = Math.round(H * dpr);
  if (canvas.width !== bw || canvas.height !== bh) {
    canvas.width = bw;
    canvas.height = bh;
    canvas.style.width = `${W}px`;
    canvas.style.height = `${H}px`;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  if (S.planets.length && _map.bounds) drawShips(ctx, _map.palette || mapPalette());
  updateMapOnboardingTarget();
}

// Dynamic ship layer: detectable foreign ships (orbiting/travelling) drawn first, then our own ship
// on top (orbiting when docked, interpolating with a dashed route in transit), then the selection
// ring. Rebuilds the screen-space hit regions each frame for tap targeting.
function drawShips(ctx, pal) {
  const nodeCoords = _map.nodeCoords;
  const selectedNodeId = (_map.selected && !_map.selected.__shipKind) ? (_map.selected.node_id ?? _map.selected.id) : null;

  const drawOrbit = (px, py, r, name) => {
    const angle = (Date.now() / 1200) % (Math.PI * 2);
    const mx = px + Math.cos(angle) * (r + 7);
    const my = py + Math.sin(angle) * (r + 7);
    drawShipMarker(ctx, mx, my, angle + Math.PI / 2, 5, pal);
    // Keep the name glued just below the orbiting marker so it travels around with the ship
    // (upright, not tilted, so it stays readable).
    drawShipNameLabel(ctx, mx, my + 10, name, pal);
    // drawOrbit is only used for our own ship, so record it as a tappable 'own' hit.
    _map.shipHits.push({ x: mx, y: my, r: MAP_SHIP_HIT_RADIUS, kind: 'own', ship: S.ship });
  };

  // Rebuilt fresh each frame: ship markers register their screen positions here for tap hit-testing.
  _map.shipHits = [];
  _map.shipClusterHits = [];

  // Other players' detectable ships (orbiting or travelling), drawn before our own ship so it
  // stays on top. Only the markers are shown — never their routes.
  drawVisibleShips(ctx, pal, nodeCoords, projectCanvas);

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
    drawShipNameLabel(ctx, sx, sy + 12, S.ship.name, pal);
    _map.shipHits.push({ x: sx, y: sy, r: MAP_SHIP_HIT_RADIUS, kind: 'own', ship: S.ship });
  } else if (shipVisuallyArrived(S.ship)) {
    // Draw the orbiting ship LAST so it sits on top of the planets and is never occluded by a
    // later-drawn neighbor. Use the ship's current node position (the full topology has it).
    const shipNodeId = S.ship.current_node_id;
    const nc = shipNodeId != null ? nodeCoords[shipNodeId] : null;
    if (nc) {
      const [px, py] = projectCanvas(nc.x, nc.y);
      const r = (selectedNodeId === shipNodeId) ? 8 : (S.mapScale < 1.2 ? 3.5 : 5);
      drawOrbit(px, py, r, S.ship.name);
    } else {
      const [sx, sy] = projectCanvas(S.ship.x, S.ship.y, S.ship.z ?? 0);
      const [dx, dy] = projectCanvas(S.ship.dest_x ?? S.ship.x + 1, S.ship.dest_y ?? S.ship.y, S.ship.dest_z ?? S.ship.z ?? 0);
      drawShipMarker(ctx, sx, sy, Math.atan2(dy - sy, dx - sx), 7, pal);
      drawShipNameLabel(ctx, sx, sy + 12, S.ship.name, pal);
      _map.shipHits.push({ x: sx, y: sy, r: MAP_SHIP_HIT_RADIUS, kind: 'own', ship: S.ship });
    }
  }

  // Ring the selected ship's marker (all ships are drawn by now, so shipHits holds final
  // positions). Matched by kind for our own ship, by id for a foreign one.
  if (_map.selected?.__shipKind) {
    const sel = _map.selected;
    const hit = _map.shipHits.find(h => sel.__shipKind === 'own'
      ? h.kind === 'own'
      : (h.kind === 'visible' && h.ship?.id === sel.ship?.id));
    if (hit) drawShipSelectionRing(ctx, hit.x, hit.y, pal);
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
          drawMap();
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
    drawMap();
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

export { moveShipTo, reloadMapData, drawMap, _map };
