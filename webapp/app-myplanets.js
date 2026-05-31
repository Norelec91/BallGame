import {
  S, api, errorMessage, navigate, el, main, register, sortPlanets, esc,
  rtsIcon, alert_, closeAccountMenu,
} from './app-core.js';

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
  badges.forEach(badge => { badge.textContent = String(count); });
}

function renderMyPlanetsRows(planets) {
  return planets.map(p => {
    const bio = (p.grass || 0) + (p.plants || 0) + (p.trees || 0) + (p.herbivores || 0) + (p.carnivores || 0);
    const capital = p.is_capital ? rtsIcon('capital', 'myplanets-capital-icon') : '';
    return `
      <div class="myplanets-row map-myplanets-row">
        <span class="myplanets-planet">
          <button class="btn btn-ghost myplanets-planet-btn" data-planet-id="${p.id}" type="button">
            ${esc(p.name)}
          </button>
        </span>
        <span class="myplanets-capital" aria-label="${p.is_capital ? 'Capital' : ''}" title="${p.is_capital ? 'Capital' : ''}">${capital}</span>
        <span class="myplanets-level">${p.level || 0}</span>
        <span class="myplanets-bio">${bio}</span>
        <span class="myplanets-stability">${p.stability || 0}</span>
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
        <span>Planet</span><span class="myplanets-capital-head" aria-hidden="true"></span><span>Level</span><span>Bio</span><span>Stability</span>
      </div>
      ${renderMyPlanetsRows(filtered)}
    </div>
  `;
}


function wireMyPlanetsList(container) {
  if (!container || container.dataset.wired === '1') return;
  container.dataset.wired = '1';
  container.addEventListener('click', e => {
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
      <div class="myplanets-drawer-intro">
        <div class="text-muted">Owned planets, sorted with your capital first.</div>
      </div>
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


document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    closeMyPlanetsPanel();
    closeMyPlanetsDrawer();
  }
});
