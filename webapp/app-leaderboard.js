import {
  S, api, errorMessage, el, esc, register, navigate, sortPlanets,
  capitalBadge, row, main, rtsIcon, alert_, closeAccountMenu, fmtNumber,
  onSSEEvent,
} from './app-core.js';

let leaderboardEntries = [];
let leaderboardLoaded = false;
let leaderboardLoading = false;

const HIDDEN_LEADERBOARD_NAMES = new Set(['doronzo empire', 'impero doronzo']);

function isHiddenLeaderboardEntry(entry) {
  return HIDDEN_LEADERBOARD_NAMES.has(String(entry?.username || '').trim().toLowerCase());
}

function leaderboardDrawer() { return el('leaderboard-drawer'); }
function leaderboardBody() { return el('leaderboard-body'); }

function closeLeaderboardDrawer() {
  leaderboardDrawer()?.classList.remove('open');
}

function renderDoronzoStatus(status = S.doronzoStatus) {
  const box = el('leaderboard-doronzo-status');
  if (!box) return;
  if (!status?.last_conqueror_id) {
    box.innerHTML = '<div class="leaderboard-doronzo-empty">NO DORONZO CONQUESTS</div>';
    return;
  }
  const name = status.last_conqueror_username || 'Unknown';
  box.innerHTML = `
    <div class="leaderboard-doronzo-label">Last Doronzo conquest</div>
    <button class="leaderboard-doronzo-last" type="button"
      data-profile-id="${status.last_conqueror_id}" data-profile-name="${esc(name)}">
      ${rtsIcon('flag')} ${esc(name)}
    </button>`;
}

function renderLeaderboardList(filter = '') {
  const list = el('leaderboard-list');
  if (!list) return;
  const q = filter.trim().toLowerCase();
  const visible = leaderboardEntries
    .filter(e => !isHiddenLeaderboardEntry(e))
    .filter(e => !q || String(e.username || '').toLowerCase().includes(q));
  if (!visible.length) {
    list.innerHTML = '<div class="empty-muted">NO PLAYERS</div>';
    return;
  }

  const rows = visible.map((e, index) => {
    const isMe = S.player && e.player_id === S.player.id;
    const nameClass = isMe ? 'text-self' : '';
    const displayRank = index + 1;
    const rank = displayRank <= 3 ? `${rtsIcon('medal')} ${fmtNumber(displayRank)}` : `#${fmtNumber(displayRank)}`;
    const asc = e.ascension ?? 0;
    const doronzo = e.doronzo_planets_conquered ?? 0;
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
        <span class="leaderboard-ascension">${rtsIcon('asc')} ${fmtNumber(asc)}</span>
        <span class="leaderboard-doronzo">${rtsIcon('planet')} ${fmtNumber(doronzo)}</span>
      </div>`;
  }).join('');

  list.innerHTML = `
    <div class="leaderboard-table inventory-table">
      <div class="leaderboard-head inventory-head">
        <span>Rank</span><span>Player</span><span>Asc</span><span>Doronzo</span>
      </div>
      ${rows}
    </div>`;
}

async function loadLeaderboard() {
  if (leaderboardLoaded || leaderboardLoading) return;
  leaderboardLoading = true;
  leaderboardBody().innerHTML = '<div class="leaderboard-drawer-state">LOADING RANKINGS...</div>';
  try {
    const [data, doronzoStatus] = await Promise.all([
      api('GET', '/players/leaderboard'),
      api('GET', '/config/doronzo-status').catch(() => null),
    ]);
    leaderboardEntries = data.entries || [];
    if (doronzoStatus) S.doronzoStatus = doronzoStatus;
    leaderboardLoaded = true;
    leaderboardBody().innerHTML = `
      <div id="leaderboard-doronzo-status" class="leaderboard-doronzo-status"></div>
      <div class="form-group leaderboard-search-group">
        <input type="search" id="lb-search" autocomplete="off" placeholder="Search player..." style="width:100%">
      </div>
      <div id="leaderboard-list"></div>
    `;
    renderDoronzoStatus(S.doronzoStatus);
    el('leaderboard-doronzo-status')?.addEventListener('click', e => {
      const btn = e.target.closest('[data-profile-id]');
      if (!btn) return;
      closeLeaderboardDrawer();
      navigate('player-profile', {
        player_id: parseInt(btn.dataset.profileId, 10),
        username: btn.dataset.profileName,
      });
    });
    renderLeaderboardList('');
    el('lb-search').addEventListener('input', e => renderLeaderboardList(e.target.value));
    el('leaderboard-list').addEventListener('click', e => {
      const btn = e.target.closest('[data-profile-id]');
      if (!btn) return;
      closeLeaderboardDrawer();
      navigate('player-profile', {
        player_id: parseInt(btn.dataset.profileId, 10),
        username: btn.dataset.profileName,
      });
    });
  } catch (e) {
    leaderboardBody().innerHTML = alert_('err', errorMessage(e, 'Unable to load rankings.'));
  } finally {
    leaderboardLoading = false;
  }
}

async function openLeaderboardDrawer() {
  leaderboardDrawer()?.classList.add('open');
  if (!leaderboardLoading) leaderboardLoaded = false;
  await loadLeaderboard();
  setTimeout(() => el('lb-search')?.focus(), 80);
}

el('rankings-btn')?.addEventListener('click', () => {
  closeAccountMenu();
  openLeaderboardDrawer();
});
el('leaderboard-close')?.addEventListener('click', closeLeaderboardDrawer);
el('leaderboard-backdrop')?.addEventListener('click', closeLeaderboardDrawer);

// Screen: Player public profile
const ROUTE_LABEL = { planet: 'planet', map: 'map', ship: 'ship', forge: 'forge' };

let viewedNpcId = null;  // the NPC whose profile is open, for live relationship-bar updates

// Relationship meter colour: red at -100, through yellow at 0, to green at +100.
function relColor(value) {
  const hue = Math.round((Math.max(-100, Math.min(100, value)) + 100) / 200 * 120);
  return `hsl(${hue}, 70%, 45%)`;
}

// The player's standing with an NPC, drawn with the shared meter (.bio-health-meter): the fill
// width maps [-100, 100] -> [0%, 100%] and its colour runs red -> green.
function relationshipBlock(value) {
  const v = Math.max(-100, Math.min(100, Number(value) || 0));
  const valText = `${v > 0 ? '+' : ''}${fmtNumber(v)}`;
  return `<div class="row"><span class="label">Relationship</span><span class="value" id="npc-rel-val">${valText}</span></div>`
    + `<div class="bio-health-meter" style="margin-top:6px"><span id="npc-rel-fill" style="width:${(v + 100) / 2}%;background:${relColor(v)}"></span></div>`;
}

register('player-profile', async ({ player_id, username } = {}) => {
  // NPCs (Doronzo, TheConquister, Kio) are players with negative ids. For an NPC profile we show
  // the current player's standing with it (a red->green bar) instead of listing its worlds.
  const isNpc = Number(player_id) < 0;
  viewedNpcId = isNpc ? Number(player_id) : null;

  let planets = [];
  let playerData = null;
  try {
    const planetData = await api('GET', `/planets/?owner_id=${player_id}&limit=500`);
    planets = planetData.planets || [];
  } catch { /* planets are optional for profile view */ }
  try {
    playerData = await api('GET', `/players/${player_id}`);
  } catch { /* ascension optional */ }

  let npcRel = null;
  if (isNpc && S.player) {
    try {
      const relData = await api('GET', `/players/${S.player.id}/relationships`);
      npcRel = (relData.relationships || []).find(r => Number(r.npc_id) === Number(player_id)) || null;
    } catch { /* relationship optional */ }
  }

  const isMe = S.player && player_id === S.player.id;
  // Fall back to the fetched username when the caller couldn't supply one (e.g. opening a
  // profile from a map ship marker, which only carries the ship name, not the owner's).
  const displayName = username || playerData?.username || 'Player';
  const capital = planets.find(p => p.is_capital);
  const ascension = playerData?.ascension ?? (isMe ? S.player?.ascension : null);
  const doronzoCount = playerData?.doronzo_planets_conquered ?? (isMe ? S.player?.doronzo_planets_conquered : null);

  const planetRows = sortPlanets(planets)
    .map(p => {
      const badge = p.is_capital ? ' ' + capitalBadge(false) : '';
      return `<div class="row"><span class="label">${esc(p.name)}${badge}</span><span class="value text-muted">Level ${fmtNumber(p.level || 0)}</span></div>`;
    }).join('');

  main().innerHTML = `
    <div class="section">
      <div class="card-title" style="margin-bottom:12px">
        ${esc(displayName)}${isMe ? ' <span class="text-self-sm">(you)</span>' : ''}
      </div>
      ${row('Planets', fmtNumber(planets.length))}
      ${capital ? row('Capital', esc(capital.name)) : ''}
      ${ascension !== null ? row('Ascension', `${rtsIcon('asc')} ${fmtNumber(ascension)}`) : ''}
      ${doronzoCount !== null ? row('Doronzo planets', fmtNumber(doronzoCount)) : ''}
      ${npcRel ? relationshipBlock(npcRel.value) : ''}
    </div>
    ${!isNpc && planets.length ? `
    <div class="section">
      <div class="card-title">Planets</div>
      ${planetRows}
    </div>` : ''}
  `;
});

onSSEEvent('doronzo_status', (data) => {
  if (!leaderboardLoaded) return;
  renderDoronzoStatus(data);
});

onSSEEvent('player', (data) => {
  if (!leaderboardLoaded || data?.doronzo_planets_conquered === undefined) return;
  const entry = leaderboardEntries.find(e => e.player_id === data.id);
  if (!entry) return;
  entry.doronzo_planets_conquered = data.doronzo_planets_conquered;
  renderLeaderboardList(el('lb-search')?.value || '');
});

// Live update of the relationship bar when standings change (the backend pushes after a hostile
// act). Only touches the DOM when the matching NPC profile is currently open.
onSSEEvent('npc_relationships', (data) => {
  if (viewedNpcId == null) return;
  const entry = (data?.relationships || []).find(r => Number(r.npc_id) === viewedNpcId);
  const fill = el('npc-rel-fill');
  if (!entry || !fill) return;
  const v = Math.max(-100, Math.min(100, Number(entry.value) || 0));
  fill.style.width = `${(v + 100) / 2}%`;
  fill.style.background = relColor(v);
  const val = el('npc-rel-val');
  if (val) val.textContent = `${v > 0 ? '+' : ''}${fmtNumber(v)}`;
});

// Exported so the Svelte TopBar's rankings button can open the (still-vanilla) leaderboard drawer.
export { openLeaderboardDrawer };
