import {
  S, api, errorMessage, navigate, el, main, register, sortPlanets, esc,
  rtsIcon, alert_, closeAccountMenu, fmtNumber,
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

function renderMyPlanetsRows(planets) {
  return planets.map(p => {
    const bio = (p.grass || 0) + (p.plants || 0) + (p.trees || 0) + (p.herbivores || 0) + (p.carnivores || 0);
    const capital = p.is_capital ? rtsIcon('capital', 'myplanets-capital-icon') : '';
    const moveBtn = canMoveShipTo(p)
      ? `<button class="myplanets-move-btn" data-move-planet-id="${p.id}" type="button" aria-label="Move ship to ${esc(p.name)}" title="Move ship here">${rtsIcon('ship')}</button>`
      : '';
    return `
      <div class="myplanets-row map-myplanets-row">
        <span class="myplanets-planet">
          <span class="myplanets-planet-line">
            <button class="myplanets-planet-name" data-planet-id="${p.id}" type="button" aria-label="Open ${esc(p.name)} planet">
              ${esc(p.name)}
            </button>
            ${moveBtn}
          </span>
        </span>
        <span class="myplanets-capital" aria-label="${p.is_capital ? 'Capital' : ''}" title="${p.is_capital ? 'Capital' : ''}">${capital}</span>
        <span class="myplanets-level">${fmtNumber(p.level || 0)}</span>
        <span class="myplanets-bio">${fmtNumber(bio)}</span>
        <span class="myplanets-stability">${fmtNumber(p.stability || 0)}</span>
      </div>`;
  }).join('');
}

function renderMyPlanetsList(query = '') {
  const list = mapMyPlanetsList() || screenMyPlanetsList() || el('myplanets-list');
  if (!list) return;

  const needle = query.trim().toLowerCase();
  const filtered = needle
    ? myPlanets.filter(p => String(p.name || '').toLowerCase().includes(needle))
    : myPlanets;

  if (!filtered.length) {
    list.innerHTML = '<div class="empty-muted">NO PLANETS FOUND</div>';
    return;
  }

  list.innerHTML = `
    <div class="myplanets-table inventory-table map-myplanets-table">
      <div class="myplanets-head inventory-head">
        <span>Planet</span><span class="myplanets-capital-head" aria-hidden="true"></span><span>Level</span><span>Biology</span><span>Stability</span>
      </div>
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
    const btn = e.target.closest('[data-planet-id]');
    if (!btn) return;
    const planet = myPlanets.find(p => p.id === parseInt(btn.dataset.planetId, 10));
    if (!planet) return;
    S.currentPlanet = planet;
    closeMyPlanetsPanel();
    closeMyPlanetsDrawer();
    navigate('planet', { planet });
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
      <div class="form-group myplanets-search-group">
        <input type="search" id="myplanets-screen-search" autocomplete="off" placeholder="Search planet..." style="width:100%">
      </div>
      <div id="myplanets-screen-list"><div class="myplanets-drawer-state">LOADING PLANETS...</div></div>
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
