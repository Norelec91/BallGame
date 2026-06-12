<script>
  // Rankings drawer (mounted into #leaderboard-drawer; host passed in to toggle .open from
  // S.leaderboardOpen). Self-contained: fetches the leaderboard + doronzo status on open and updates
  // live from SSE. Replaces app-leaderboard.js's drawer (loadLeaderboard/renderLeaderboardList/…).
  import { onDestroy } from 'svelte';
  import { sStore } from './store.js';
  import { S, api, navigate, onSSEEvent, rtsIcon, fmtNumber, errorMessage } from '../app-core.js';

  export let host = null;
  const leaderboardOpen = sStore('leaderboardOpen');
  const player = sStore('player');

  const HIDDEN = new Set(['doronzo empire', 'impero doronzo']);
  const isHidden = (e) => HIDDEN.has(String(e?.username || '').trim().toLowerCase());

  let entries = [];
  let doronzo = null;
  let loaded = false, loading = false, error = '';
  let query = '';

  $: if (host) host.classList.toggle('open', !!$leaderboardOpen);
  // Fetch when the drawer opens (once); re-fetch each open so it stays fresh.
  $: if ($leaderboardOpen && !loading) load();

  async function load() {
    if (loaded) return;
    loading = true; error = '';
    try {
      const [data, ds] = await Promise.all([
        api('GET', '/players/leaderboard'),
        api('GET', '/config/doronzo-status').catch(() => null),
      ]);
      entries = data.entries || [];
      doronzo = ds || doronzo;
      loaded = true;
    } catch (e) { error = errorMessage(e, 'Unable to load rankings.'); }
    finally { loading = false; }
  }
  function close() { S.leaderboardOpen = false; }
  function openProfile(e) { close(); navigate('player-profile', { player_id: e.player_id, username: e.username }); }

  $: visible = entries.filter((e) => !isHidden(e))
    .filter((e) => !query.trim() || String(e.username || '').toLowerCase().includes(query.trim().toLowerCase()));

  // Live updates: doronzo banner + a player's doronzo count.
  const offDoronzo = onSSEEvent('doronzo_status', (d) => { if (loaded) doronzo = d; });
  const offPlayer = onSSEEvent('player', (d) => {
    if (!loaded || d?.doronzo_planets_conquered === undefined) return;
    const ent = entries.find((e) => e.player_id === d.id);
    if (ent) { ent.doronzo_planets_conquered = d.doronzo_planets_conquered; entries = entries; }
  });
  onDestroy(() => { offDoronzo && offDoronzo(); offPlayer && offPlayer(); });
</script>

<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
<div id="leaderboard-backdrop" on:click={close}></div>
<div id="leaderboard-panel">
  <div id="leaderboard-header" class="drawer-header">
    <h3>Rankings</h3>
    <div class="drawer-header-actions">
      <button class="btn btn-ghost btn-icon drawer-close" aria-label="Close" on:click={close}>{@html rtsIcon('close')}</button>
    </div>
  </div>
  <div id="leaderboard-body">
    {#if loading && !loaded}
      <div class="leaderboard-drawer-state">LOADING RANKINGS...</div>
    {:else if error}
      <div class="alert alert-err">{error}</div>
    {:else}
      <div class="leaderboard-doronzo-status">
        {#if !doronzo?.last_conqueror_id}
          <div class="leaderboard-doronzo-empty">NO DORONZO CONQUESTS</div>
        {:else}
          <div class="leaderboard-doronzo-label">Last Doronzo conquest</div>
          <button class="leaderboard-doronzo-last" type="button"
            on:click={() => openProfile({ player_id: doronzo.last_conqueror_id, username: doronzo.last_conqueror_username || 'Unknown' })}>
            {@html rtsIcon('flag')} {doronzo.last_conqueror_username || 'Unknown'}
          </button>
        {/if}
      </div>
      <div class="form-group leaderboard-search-group">
        <input type="search" autocomplete="off" placeholder="Search player..." style="width:100%" bind:value={query}>
      </div>
      {#if !visible.length}
        <div class="empty-muted">NO PLAYERS</div>
      {:else}
        <div class="leaderboard-table inventory-table">
          <div class="leaderboard-head inventory-head"><span>Rank</span><span>Player</span><span>Asc</span><span>Doronzo</span></div>
          {#each visible as e, i (e.player_id)}
            <div class="leaderboard-row">
              <span class="leaderboard-rank">{#if i < 3}{@html rtsIcon('medal')} {fmtNumber(i + 1)}{:else}#{fmtNumber(i + 1)}{/if}</span>
              <span class="leaderboard-player">
                <button class="leaderboard-player-name {$player && e.player_id === $player.id ? 'text-self' : ''}" type="button"
                  aria-label="Open {e.username} profile" on:click={() => openProfile(e)}>{e.username}</button>
              </span>
              <span class="leaderboard-ascension">{@html rtsIcon('asc')} {fmtNumber(e.ascension ?? 0)}</span>
              <span class="leaderboard-doronzo">{@html rtsIcon('planet')} {fmtNumber(e.doronzo_planets_conquered ?? 0)}</span>
            </div>
          {/each}
        </div>
      {/if}
    {/if}
  </div>
</div>
