<script>
  // Rankings drawer (mounted into #leaderboard-drawer; host passed in to toggle .open from
  // S.leaderboardOpen). Self-contained: re-fetches the leaderboard each time it opens. Three rankings
  // over the same entries — ascension, planets owned, weighted ball points — picked by tab and ranked
  // client-side; the NPCs follow each ranking, unranked. Replaces app-leaderboard.js's drawer
  // (loadLeaderboard/renderLeaderboardList/…).
  import { sStore } from './store.js';
  import { S, api, navigate, fmtNumber, errorMessage } from '../lib/app-core.js';
  import Icon from './ui/Icon.svelte';

  const leaderboardOpen = sStore('leaderboardOpen');
  const player = sStore('player');

  // NPC players live in the negative id space: never ranked. The server lists them apart (data.npcs) and
  // they are shown, unranked, after the ranked players.
  const isNpc = (e) => Number(e?.player_id) < 0;

  // Ranking tabs: the entry field each one sorts by, its column header and icon. Ball points get a
  // compact format (they reach the billions); the exact value is in the cell's title.
  const METRICS = [
    { key: 'ascension', label: 'Ascension', icon: 'asc' },
    { key: 'planets', label: 'Planets', icon: 'planet' },
    { key: 'ball_points', label: 'Balls', icon: 'crystal', compact: true },
  ];
  const compactFmt = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });

  let entries = [];
  let npcs = [];
  let loaded = false, loading = false, error = '';
  let query = '';
  let metric = METRICS[0];

  // Re-fetch every time the drawer opens so the rankings stay fresh (the previous list stays on
  // screen while it reloads).
  let wasOpen = false;
  $: { if ($leaderboardOpen && !wasOpen) load(); wasOpen = $leaderboardOpen; }

  async function load() {
    if (loading) return;
    loading = true; error = '';
    try {
      const data = await api('GET', '/players/leaderboard');
      entries = data.entries || [];
      npcs = data.npcs || [];
      loaded = true;
    } catch (e) { error = errorMessage(e, 'Unable to load rankings.'); }
    finally { loading = false; }
  }
  function close() { S.leaderboardOpen = false; }
  function openProfile(e) { close(); navigate('player-profile', { player_id: e.player_id, username: e.username }); }

  const metricValue = (e, m) => Number(e?.[m.key] ?? 0);
  const fmtMetric = (v, m) => (m.compact ? compactFmt.format(v) : fmtNumber(v));

  // Rank over the full list first (ties broken by username), then filter by the search, so a
  // searched player keeps their real position.
  $: ranked = entries.filter((e) => !isNpc(e))
    .slice()
    .sort((a, b) => metricValue(b, metric) - metricValue(a, metric)
      || String(a.username || '').localeCompare(String(b.username || '')))
    .map((e, i) => ({ ...e, pos: i + 1 }));
  $: visible = ranked
    .filter((e) => !query.trim() || String(e.username || '').toLowerCase().includes(query.trim().toLowerCase()));
  // The NPCs, after the ranked players and outside the ranking, by the same metric. Hidden while searching:
  // the search finds players.
  $: visibleNpcs = query.trim() ? [] : npcs.slice()
    .sort((a, b) => metricValue(b, metric) - metricValue(a, metric)
      || String(a.username || '').localeCompare(String(b.username || '')));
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
      <div class="leaderboard-tabs" role="tablist" aria-label="Ranking">
        {#each METRICS as m (m.key)}
          <button type="button" role="tab" aria-selected={metric.key === m.key}
            class="btn {metric.key === m.key ? 'btn-primary' : 'btn-ghost'}" on:click={() => (metric = m)}>
            <Icon name={m.icon} /> {m.label}
          </button>
        {/each}
      </div>
      <div class="form-group leaderboard-search-group">
        <input type="search" autocomplete="off" placeholder="Search player..." style="width:100%" bind:value={query}>
      </div>
      {#if !visible.length && !visibleNpcs.length}
        <div class="empty-muted">NO PLAYERS</div>
      {:else}
        <div class="leaderboard-table inventory-table">
          <div class="leaderboard-head inventory-head"><span>Rank</span><span>Player</span><span>{metric.label}</span></div>
          {#each visible as e (e.player_id)}
            <div class="leaderboard-row">
              <span class="leaderboard-rank">{#if e.pos <= 3}<Icon name="medal" /> {fmtNumber(e.pos)}{:else}#{fmtNumber(e.pos)}{/if}</span>
              <span class="leaderboard-player">
                <button class="leaderboard-player-name {$player && e.player_id === $player.id ? 'text-self' : ''}" type="button"
                  aria-label="Open {e.username} profile" on:click={() => openProfile(e)}>{e.username}</button>
              </span>
              <span class="leaderboard-ascension" title={fmtNumber(metricValue(e, metric))}><Icon name={metric.icon} /> {fmtMetric(metricValue(e, metric), metric)}</span>
            </div>
          {/each}
          {#each visibleNpcs as e (e.player_id)}
            <div class="leaderboard-row leaderboard-row-npc">
              <span class="leaderboard-rank"></span>
              <span class="leaderboard-player">
                <button class="leaderboard-player-name" type="button"
                  aria-label="Open {e.username} profile" on:click={() => openProfile(e)}>{e.username}</button>
              </span>
              <span class="leaderboard-ascension" title={fmtNumber(metricValue(e, metric))}><Icon name={metric.icon} /> {fmtMetric(metricValue(e, metric), metric)}</span>
            </div>
          {/each}
        </div>
      {/if}
    {/if}
  </div>
</div>
</div>
