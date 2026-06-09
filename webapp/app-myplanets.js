import {
  S, api, errorMessage, navigate, el, main, register, sortPlanets, esc,
  rtsIcon, ballColorSwatch, alert_, closeAccountMenu, fmtNumber,
} from './app-core.js';
import { moveShipTo } from './app-map.js';

let myPlanets = [];
let myPlanetsLoaded = false;
let myPlanetsLoading = false;
let myPlanetsOutsideHandler = null;

function closeMyPlanetsDrawer() {
  el('myplanets-drawer')?.classList.remove('open');
  el('myplanets-menu-btn')?.setAttribute('aria-expanded', 'false');
}

function mapMyPlanetsPanel() { return el('map-myplanets-panel'); }
function mapMyPlanetsToggle() { return el('map-myplanets-toggle'); }
function mapMyPlanetsList() { return el('map-myplanets-list'); }
function mapMyPlanetsSearch() { return el('map-myplanets-search'); }
function mapMyPlanetsCount() { return el('map-myplanets-count'); }
function screenMyPlanetsList() { return el('myplanets-screen-list'); }
function screenMyPlanetsSearch() { return el('myplanets-screen-search'); }
function myPlanetsDrawerBody() { return el('myplanets-body'); }

function updateMyPlanetsCount() {
  const count = myPlanetsLoaded ? myPlanets.length : 0;
  const badges = [mapMyPlanetsCount()].filter(Boolean);
  badges.forEach(badge => { badge.textContent = fmtNumber(count); });
}

function canMoveShipTo(p) {
  const ship = S.ship;
  if (!ship || p.node_id == null) return false;
  // Already docked at this planet's node (not traveling) — nowhere to move to.
  if (ship.arrival_epoch_seconds === 0 && ship.current_node_id === p.node_id) return false;
  return true;
}

function planetBioTotal(p) {
  return (p.grass || 0) + (p.plants || 0) + (p.trees || 0) + (p.herbivores || 0) + (p.carnivores || 0);
}

function planetProgress(value, max = 5) {
  const n = Math.max(0, Math.min(max, Number(value || 0)));
  return Math.round((n / max) * 100);
}

function avgOwnedStability(planets) {
  if (!planets.length) return 0;
  return planets.reduce((sum, p) => sum + Number(p.stability || 0), 0) / planets.length;
}

function climateValue(p, key) {
  const n = Number(p?.[key] || 0);
  return Math.max(0, Math.min(100, n));
}

function climateCenterRatio(value) {
  const numericValue = climateValue({ value }, 'value');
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

function renderMyPlanetsSummary(planets) {
  const avgStability = avgOwnedStability(planets);
  return `
    <div class="myplanets-summary-grid">
      <div class="myplanets-summary-tile">
        <span class="myplanets-summary-label">Owned planets</span>
        <strong>${fmtNumber(planets.length)}</strong>
      </div>
      <div class="myplanets-summary-tile">
        <span class="myplanets-summary-label">Average stability</span>
        <strong>${fmtNumber(avgStability.toFixed(1))}/5</strong>
      </div>
    </div>
  `;
}

function renderMyPlanetsRows(planets) {
  return planets.map(p => {
    const bio = planetBioTotal(p);
    const stability = Math.max(0, Math.min(5, Number(p.stability || 0)));
    const level = Number(p.level || 0);
    const atmo = climateValue(p, 'atmosphere');
    const temp = climateValue(p, 'temperature');
    const isHere = S.ship && S.ship.arrival_epoch_seconds === 0 && S.ship.current_node_id === p.node_id;
    const productionColor = p.ball_color || 'red';
    const moveBtn = canMoveShipTo(p)
      ? `<button class="btn btn-sm myplanets-move-btn" data-move-planet-id="${p.id}" type="button" aria-label="Move ship to ${esc(p.name)}" title="Move ship here">${rtsIcon('ship')}<span>Move Here</span></button>`
      : `<span class="btn btn-sm myplanets-location-chip ${isHere ? 'is-here' : ''}" role="status">${isHere ? 'YOU ARE HERE' : 'No route'}</span>`;
    return `
      <article class="myplanets-card map-myplanets-row item-row-actionable"
        role="button"
        tabindex="0"
        aria-expanded="false"
        title="Toggle planet details"
        data-myplanets-row="1"
        data-planet-row-id="${p.id}">
        <div class="myplanets-card-main">
          <div class="myplanets-planet-name" aria-label="${esc(p.name)}">
            ${ballColorSwatch(productionColor, 'myplanets-production-ball')}
            <span class="myplanets-planet-name-text">${esc(p.name)}</span>
            ${p.is_capital ? `<span class="chip chip-warn myplanets-name-tag myplanets-capital-chip">${rtsIcon('capital')} Capital</span>` : ''}
            <span class="chip chip-accent myplanets-name-tag">Level ${fmtNumber(level)}</span>
          </div>
          <div class="myplanets-card-badges">
            ${moveBtn}
            <span class="inventory-item-expand-indicator myplanets-expand-indicator" aria-hidden="true">▾</span>
          </div>
        </div>

        <div class="myplanets-row-details" aria-label="Planet details">
          <div class="myplanets-card-stats" aria-label="Planet stats">
            <div class="myplanets-stat">
              <span>Stability</span>
              <strong>${fmtNumber(stability)}/5</strong>
              <em class="myplanets-positive-meter"><i style="width:${planetProgress(stability, 5)}%"></i></em>
            </div>
            <div class="myplanets-stat">
              <span>Biology</span>
              <strong>${fmtNumber(bio)}/25</strong>
              <em class="myplanets-positive-meter"><i style="width:${planetProgress(bio, 25)}%"></i></em>
            </div>
            <div class="myplanets-stat myplanets-climate-stat">
              <span>${rtsIcon('atmo')} Atmosphere</span>
              <strong>${fmtNumber(atmo)}</strong>
              <em class="myplanets-climate-meter"><i style="width:${planetProgress(atmo, 100)}%;background:${climateMeterColor(atmo)}"></i></em>
            </div>
            <div class="myplanets-stat myplanets-climate-stat">
              <span>${rtsIcon('temp')} Temperature</span>
              <strong>${fmtNumber(temp)}</strong>
              <em class="myplanets-climate-meter"><i style="width:${planetProgress(temp, 100)}%;background:${climateMeterColor(temp)}"></i></em>
            </div>
          </div>

          <div class="myplanets-card-actions">
            <button class="btn btn-sm myplanets-open-btn" data-planet-id="${p.id}" type="button">Open</button>
          </div>
        </div>
      </article>`;
  }).join('');
}

function setMyPlanetsRowExpanded(row, expanded) {
  if (!row) return;
  row.classList.toggle('is-expanded', !!expanded);
  row.setAttribute('aria-expanded', expanded ? 'true' : 'false');
}

function toggleMyPlanetsRow(row) {
  if (!row) return;
  const willExpand = !row.classList.contains('is-expanded');
  const container = row.closest('.myplanets-card-list');
  if (container) {
    container.querySelectorAll('[data-myplanets-row].is-expanded').forEach(openRow => {
      if (openRow !== row) setMyPlanetsRowExpanded(openRow, false);
    });
  }
  setMyPlanetsRowExpanded(row, willExpand);
}

function renderMyPlanetsList(query = '') {
  const list = mapMyPlanetsList() || screenMyPlanetsList() || el('myplanets-list');
  if (!list) return;

  const needle = query.trim().toLowerCase();
  const filtered = needle
    ? myPlanets.filter(p => String(p.name || '').toLowerCase().includes(needle))
    : myPlanets;

  if (!filtered.length) {
    list.innerHTML = `
      ${myPlanets.length ? renderMyPlanetsSummary(myPlanets) : ''}
      <div class="empty-muted myplanets-empty">NO PLANETS FOUND</div>
    `;
    return;
  }

  list.innerHTML = `
    ${renderMyPlanetsSummary(myPlanets)}
    <div class="myplanets-card-list">
      ${renderMyPlanetsRows(filtered)}
    </div>
  `;
}


function wireMyPlanetsList(container) {
  if (!container || container.dataset.wired === '1') return;
  container.dataset.wired = '1';
  container.addEventListener('click', e => {
    const moveBtn = e.target.closest('[data-move-planet-id]');
    if (moveBtn) {
      const planet = myPlanets.find(p => p.id === parseInt(moveBtn.dataset.movePlanetId, 10));
      if (!planet) return;
      closeMyPlanetsPanel();
      closeMyPlanetsDrawer();
      if (S.route !== 'map') navigate('map');
      moveShipTo(planet);
      return;
    }
    const openBtn = e.target.closest('.myplanets-open-btn[data-planet-id]');
    if (openBtn) {
      const planet = myPlanets.find(p => p.id === parseInt(openBtn.dataset.planetId, 10));
      if (!planet) return;
      S.currentPlanet = planet;
      closeMyPlanetsPanel();
      closeMyPlanetsDrawer();
      navigate('planet', { planet });
      return;
    }
    const row = e.target.closest('[data-myplanets-row]');
    if (!row || !container.contains(row)) return;
    toggleMyPlanetsRow(row);
  });
  container.addEventListener('keydown', e => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (e.target.closest('button, input, a')) return;
    const row = e.target.closest('[data-myplanets-row]');
    if (!row || !container.contains(row)) return;
    e.preventDefault();
    toggleMyPlanetsRow(row);
  });
}

async function loadMyPlanets({ force = false } = {}) {
  const activeList = mapMyPlanetsList() || screenMyPlanetsList() || el('myplanets-list');
  const activeSearch = mapMyPlanetsSearch() || screenMyPlanetsSearch() || el('myplanets-search');

  if ((myPlanetsLoaded && !force) || myPlanetsLoading) {
    updateMyPlanetsCount();
    renderMyPlanetsList(activeSearch?.value || '');
    wireMyPlanetsList(activeList);
    return;
  }

  myPlanetsLoading = true;
  if (activeList) activeList.innerHTML = '<div class="myplanets-drawer-state">LOADING PLANETS...</div>';

  try {
    const data = await api('GET', `/planets/?owner_id=${S.player.id}&limit=500`);
    myPlanets = sortPlanets(data.planets || []);
    myPlanetsLoaded = true;
    updateMyPlanetsCount();

    if (!myPlanets.length) {
      if (activeList) activeList.innerHTML = '<div class="empty-muted">NO PLANETS</div>';
      return;
    }

    renderMyPlanetsList(activeSearch?.value || '');
    wireMyPlanetsList(activeList);
  } catch (e) {
    const err = alert_('err', errorMessage(e, 'Unable to load planets.'));
    if (activeList) activeList.innerHTML = err;
  } finally {
    myPlanetsLoading = false;
  }
}


function closeMyPlanetsPanel() {
  mapMyPlanetsPanel()?.classList.add('is-hidden');
  mapMyPlanetsToggle()?.setAttribute('aria-expanded', 'false');
}

async function openMyPlanetsPanel() {
  if (!S.player) return;
  const panel = mapMyPlanetsPanel();
  const toggle = mapMyPlanetsToggle();
  if (!panel || !toggle) return;

  el('map-sensor-panel')?.classList.add('is-hidden');
  el('map-sensor-toggle')?.setAttribute('aria-expanded', 'false');
  panel.classList.remove('is-hidden');
  toggle.setAttribute('aria-expanded', 'true');

  await loadMyPlanets({ force: true });
  wireMyPlanetsList(mapMyPlanetsList());
  const search = mapMyPlanetsSearch();
  if (search && search.dataset.wired !== '1') {
    search.dataset.wired = '1';
    search.addEventListener('input', e => renderMyPlanetsList(e.target.value));
  }
  setTimeout(() => search?.focus(), 80);
}

async function toggleMyPlanetsPanel() {
  const panel = mapMyPlanetsPanel();
  if (!panel) return;
  if (panel.classList.contains('is-hidden')) await openMyPlanetsPanel();
  else closeMyPlanetsPanel();
}

async function openMyPlanetsDrawer() {
  if (!S.player) return;
  closeMyPlanetsPanel();
  closeAccountMenu();
  navigate('myplanets');
}

register('myplanets', async () => {
  closeMyPlanetsPanel();
  closeMyPlanetsDrawer();
  main().innerHTML = `
    <div class="section myplanets-view-section">
      <div class="card-title">MY PLANETS</div>
      <div class="form-group leaderboard-search-group myplanets-search-group">
        <input class="myplanets-screen-search" type="search" id="myplanets-screen-search" autocomplete="off" placeholder="Search planet...">
      </div>
      <div id="myplanets-screen-list" class="myplanets-screen-list"><div class="myplanets-drawer-state">LOADING PLANETS...</div></div>
    </div>
  `;

  const search = screenMyPlanetsSearch();
  search?.addEventListener('input', e => renderMyPlanetsList(e.target.value));
  await loadMyPlanets({ force: true });
  wireMyPlanetsList(screenMyPlanetsList());
});


document.addEventListener('click', e => {
  if (e.target.closest('#myplanets-menu-btn')) openMyPlanetsDrawer();
});

if (myPlanetsOutsideHandler) document.removeEventListener('pointerdown', myPlanetsOutsideHandler, true);
myPlanetsOutsideHandler = e => {
  const panel = mapMyPlanetsPanel();
  const toggle = mapMyPlanetsToggle();
  if (!panel || panel.classList.contains('is-hidden')) return;
  if (panel.contains(e.target) || toggle?.contains(e.target)) return;
  closeMyPlanetsPanel();
};
document.addEventListener('pointerdown', myPlanetsOutsideHandler, true);

el('myplanets-close')?.addEventListener('click', closeMyPlanetsDrawer);
el('myplanets-backdrop')?.addEventListener('click', closeMyPlanetsDrawer);
