import {
  S, api, el, esc, register, navigate, navigateBack, withScreen, sortPlanets,
  capitalBadge, coords, row, main, rtsIcon,
} from './app-core.js';

// Screen: Leaderboard
register('leaderboard', async () => {
  await withScreen(async () => {
    const data = await api('GET', '/players/leaderboard');
    const entries = data.entries || [];

    main().innerHTML = `
      <div class="section section-compact" id="lb-table-section">
        <div class="card-title secondary-title">LEADERBOARD</div>
        <div class="form-group leaderboard-search-group">
          <input type="search" id="lb-search" autocomplete="off" placeholder="Search player..." style="width:100%">
        </div>
        <div id="lb-list"></div>
      </div>
    `;

    function renderList(filter) {
      const q = (filter || '').toLowerCase();
      const visible = entries.filter(e => !q || e.username.toLowerCase().includes(q));
      if (!visible.length) {
        el('lb-list').innerHTML = '<div class="empty-muted">NO PLAYERS</div>';
        return;
      }
      const rows = visible.map(e => {
        const isMe = S.player && e.player_id === S.player.id;
        const nameClass = isMe ? 'text-self' : '';
        const rank = e.rank <= 3 ? `${rtsIcon('medal')} ${e.rank}` : `#${e.rank}`;
        const asc = e.ascension ?? 0;
        return `
          <div class="leaderboard-row">
            <span class="leaderboard-rank">${rank}</span>
            <span class="leaderboard-player">
              <button class="leaderboard-player-name ${nameClass}"
                data-profile-id="${e.player_id}" data-profile-name="${esc(e.username)}"
                type="button" aria-label="Open ${esc(e.username)} profile">
                ${esc(e.username)}
              </button>
            </span>
            <span class="leaderboard-ascension">${rtsIcon('asc')} ${asc}</span>
          </div>`;
      }).join('');
      el('lb-list').innerHTML = `
        <div class="leaderboard-table inventory-table">
          <div class="leaderboard-head inventory-head">
            <span>Rank</span><span>Player</span><span>Ascension</span>
          </div>
          ${rows}
        </div>`;
    }

    renderList('');
    el('lb-search').addEventListener('input', e => renderList(e.target.value));

    el('lb-list').addEventListener('click', e => {
      const btn = e.target.closest('[data-profile-id]');
      if (!btn) return;
      navigate('player-profile', {
        player_id: parseInt(btn.dataset.profileId),
        username: btn.dataset.profileName,
      });
    });
  });
});

// Screen: Player public profile
const ROUTE_LABEL = { leaderboard: 'leaderboard', planet: 'planet', map: 'map', ship: 'ship' };

register('player-profile', async ({ player_id, username } = {}) => {
  await withScreen(async () => {
    let planets = [];
    let playerData = null;
    try {
      const planetData = await api('GET', `/planets/?owner_id=${player_id}&limit=500`);
      planets = planetData.planets || [];
    } catch { /* planets are optional for profile view */ }
    try {
      playerData = await api('GET', `/players/${player_id}`);
    } catch { /* ascension optional */ }

    const isMe = S.player && player_id === S.player.id;
    const capital = planets.find(p => p.is_capital);
    const ascension = playerData?.ascension ?? (isMe ? S.player?.ascension : null);

    const planetRows = sortPlanets(planets)
      .map(p => {
        const badge = p.is_capital ? ' ' + capitalBadge(false) : '';
        return `<div class="row"><span class="label">${esc(p.name)}${badge}</span><span class="value text-muted">Level ${p.level || 0}</span></div>`;
      }).join('');

    main().innerHTML = `
      <div class="section">
        <div class="card-title" style="margin-bottom:12px">
          ${esc(username)}${isMe ? ' <span class="text-self-sm">(you)</span>' : ''}
        </div>
        ${row('Planets', String(planets.length))}
        ${capital ? row('Capital', esc(capital.name)) : ''}
        ${ascension !== null ? row('Ascension', `${rtsIcon('asc')} ${ascension}`) : ''}
      </div>
      ${planets.length ? `
      <div class="section">
        <div class="card-title">Planets</div>
        ${planetRows}
      </div>` : ''}
      <div class="section">
        <button class="btn btn-ghost btn-full back-to-btn" id="back-to-lb">${(() => { const r = S.navHistory[S.navHistory.length - 1]?.route; return r ? `Back to ${ROUTE_LABEL[r] || r}` : 'Back'; })()}</button>
      </div>
    `;

    el('back-to-lb').addEventListener('click', () => navigateBack());
  });
});
