<script>
  // Rankings drawer (mounted into #leaderboard-drawer; host passed in to toggle .open from
  // S.leaderboardOpen). Self-contained: fetches the leaderboard on open. Replaces app-leaderboard.js's
  // drawer (loadLeaderboard/renderLeaderboardList/…).
  import { sStore } from './store.js';
  import { S, api, navigate, fmtNumber, errorMessage } from '../lib/app-core.js';
  import Icon from './ui/Icon.svelte';

  const leaderboardOpen = sStore('leaderboardOpen');
  const player = sStore('player');

  // NPC players live in the negative id space — hide them all from the leaderboard.
  const isNpc = (e) => Number(e?.player_id) < 0;

  let entries = [];
  let loaded = false, loading = false, error = '';
  let query = '';

  // Fetch when the drawer opens (once); re-fetch each open so it stays fresh.
  $: if ($leaderboardOpen && !loading) load();

  async function load() {
    if (loaded) return;
    loading = true; error = '';
    try {
      const data = await api('GET', '/players/leaderboard');
      entries = data.entries || [];
      loaded = true;
    } catch (e) { error = errorMessage(e, 'Unable to load rankings.'); }
    finally { loading = false; }
  }
  function close() { S.leaderboardOpen = false; }
  function openProfile(e) { close(); navigate('player-profile', { player_id: e.player_id, username: e.username }); }

  $: visible = entries.filter((e) => !isNpc(e))
    .filter((e) => !query.trim() || String(e.username || '').toLowerCase().includes(query.trim().toLowerCase()));
</script>

<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
<div id="leaderboard-drawer" class:open={$leaderboardOpen}>
<div id="leaderboard-backdrop" on:click={close}></div>
<div id="leaderboard-panel">
  <div id="leaderboard-header" class="drawer-header">
    <h3>Rankings</h3>
    <div class="drawer-header-actions">
      <button class="btn btn-ghost btn-icon drawer-close" aria-label="Close" on:click={close}><Icon name="close" /></button>
    </div>
  </div>
  <div id="leaderboard-body">
    {#if loading && !loaded}
      <div class="leaderboard-drawer-state">LOADING RANKINGS...</div>
    {:else if error}
      <div class="alert alert-err">{error}</div>
    {:else}
      <div class="form-group leaderboard-search-group">
        <input type="search" autocomplete="off" placeholder="Search player..." style="width:100%" bind:value={query}>
      </div>
      {#if !visible.length}
        <div class="empty-muted">NO PLAYERS</div>
      {:else}
        <div class="leaderboard-table inventory-table">
          <div class="leaderboard-head inventory-head"><span>Rank</span><span>Player</span><span>Ascension</span></div>
          {#each visible as e, i (e.player_id)}
            <div class="leaderboard-row">
              <span class="leaderboard-rank">{#if i < 3}<Icon name="medal" /> {fmtNumber(i + 1)}{:else}#{fmtNumber(i + 1)}{/if}</span>
              <span class="leaderboard-player">
                <button class="leaderboard-player-name {$player && e.player_id === $player.id ? 'text-self' : ''}" type="button"
                  aria-label="Open {e.username} profile" on:click={() => openProfile(e)}>{e.username}</button>
              </span>
              <span class="leaderboard-ascension"><Icon name="asc" /> {fmtNumber(e.ascension ?? 0)}</span>
            </div>
          {/each}
        </div>
      {/if}
    {/if}
  </div>
</div>
</div>
