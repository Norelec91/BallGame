import {
  S, api, register, navigate, el, main, withScreen, sortPlanets, esc,
  capitalBadge, coords, rtsIcon,
} from './app-core.js';

// Screen: My Planets
register('myplanets', async () => {
  await withScreen(async () => {
    const data = await api('GET', `/planets/?owner_id=${S.player.id}&limit=500`);
    let planets = sortPlanets(data.planets || []);

    if (!planets.length) {
      main().innerHTML = '<div class="empty-muted">NO PLANETS</div>';
      return;
    }

    const renderRows = (query = '') => {
      const needle = query.trim().toLowerCase();
      const filtered = needle
        ? planets.filter(p => String(p.name || '').toLowerCase().includes(needle))
        : planets;

      if (!filtered.length) {
        el('myplanets-list').innerHTML = '<div class="empty-muted">NO PLANETS FOUND</div>';
        return;
      }

      const rows = filtered.map(p => {
        const bio = (p.grass || 0) + (p.plants || 0) + (p.trees || 0) + (p.herbivores || 0) + (p.carnivores || 0);
        const capital = p.is_capital ? rtsIcon('capital', 'myplanets-capital-icon') : '';
        return `
          <div class="myplanets-row">
            <span class="myplanets-planet">
              <button class="btn btn-ghost myplanets-planet-btn" data-planet-id="${p.id}">
                ${esc(p.name)}
              </button>
            </span>
            <span class="myplanets-capital" aria-label="${p.is_capital ? 'Capital' : ''}" title="${p.is_capital ? 'Capital' : ''}">${capital}</span>
            <span class="myplanets-level">${p.level || 0}</span>
            <span class="myplanets-bio">${bio}</span>
            <span class="myplanets-stability">${p.stability || 0}</span>
          </div>`;
      }).join('');

      el('myplanets-list').innerHTML = `
        <div class="myplanets-table inventory-table">
          <div class="myplanets-head inventory-head">
            <span>Planet</span><span class="myplanets-capital-head" aria-hidden="true"></span><span>Level</span><span>Bio</span><span>Stability</span>
          </div>
          ${rows}
        </div>
      `;
    };

    main().innerHTML = `
      <div class="section section-compact" id="myplanets-table-section">
        <div class="card-title secondary-title">MY PLANETS <span style="color:var(--text-muted);font-weight:400;font-size:0.9em">(${planets.length})</span></div>
        <div class="form-group myplanets-search-group">
          <input type="search" id="myplanets-search" autocomplete="off" placeholder="Search planet..." style="width:100%">
        </div>
        <div id="myplanets-list"></div>
      </div>
    `;

    renderRows();

    el('myplanets-search').addEventListener('input', e => renderRows(e.target.value));

    el('myplanets-list').addEventListener('click', e => {
      const btn = e.target.closest('[data-planet-id]');
      if (!btn) return;
      const planet = planets.find(p => p.id === parseInt(btn.dataset.planetId));
      if (planet) {
        S.currentPlanet = planet;
        navigate('planet', { planet });
      }
    }, { signal: S.screenAbort.signal });
  });
});
