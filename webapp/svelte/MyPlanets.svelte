<script>
  // My Planets screen — owns the full `myplanets` route. Owned-worlds list with a summary, search, an
  // accordion row (one open at a time), and Move Here / Open actions. (The old imperative app-myplanets.js
  // — a dead drawer/map-overlay that this component superseded — has been deleted.)
  import { onMount } from 'svelte';
  import { S, api, errorMessage, navigate, sortPlanets, fmtNumber } from '../lib/app-core.js';
  import { sStore } from './store.js';
  import { moveShipTo } from '../lib/map-logic.js';
  import Icon from './ui/Icon.svelte';
  import BallSwatch from './ui/BallSwatch.svelte';
  import Alert from './ui/Alert.svelte';

  // Subscribe to the global ship so the per-row "Move Here" / "you are here" badges react when the ship
  // moves or arrives while this list is open (the row helpers take the live ship as an argument).
  const shipStore = sStore('ship');

  let planets = [];
  let loading = true;
  let error = '';
  let query = '';
  let expandedId = null;

  const bioTotal = (p) => (p.grass || 0) + (p.plants || 0) + (p.trees || 0) + (p.herbivores || 0) + (p.carnivores || 0);
  const progress = (v, max = 5) => Math.round((Math.max(0, Math.min(max, Number(v || 0))) / max) * 100);
  const climateValue = (p, key) => Math.max(0, Math.min(100, Number(p?.[key] || 0)));
  const centerRatio = (v) => 1 - Math.abs(Math.max(0, Math.min(100, Number(v || 0))) - 50) / 50;
  function climateColor(value) {
    const t = Math.max(0, Math.min(1, centerRatio(value)));
    const red = [224, 64, 64], yellow = [214, 182, 66], green = [48, 208, 96];
    const mix = (a, b, amt) => a.map((c, i) => Math.round(c + (b[i] - c) * amt));
    const rgb = t < 0.5 ? mix(red, yellow, t / 0.5) : mix(yellow, green, (t - 0.5) / 0.5);
    return `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
  }
  const canMove = (p, ship) => {
    if (!ship || p.node_id == null) return false;
    if (ship.arrival_epoch_seconds === 0 && ship.current_node_id === p.node_id) return false;
    return true;
  };
  const isHere = (p, ship) => !!ship && ship.arrival_epoch_seconds === 0 && ship.current_node_id === p.node_id;

  $: needle = query.trim().toLowerCase();
  $: filtered = needle ? planets.filter((p) => String(p.name || '').toLowerCase().includes(needle)) : planets;
  $: avgStability = planets.length ? planets.reduce((s, p) => s + Number(p.stability || 0), 0) / planets.length : 0;

  onMount(async () => {
    try {
      const data = await api('GET', `/planets/?owner_id=${S.player.id}&limit=500`);
      planets = sortPlanets(data.planets || []);
    } catch (e) {
      error = errorMessage(e, 'Unable to load planets.');
    } finally {
      loading = false;
    }
  });

  function toggle(p) { expandedId = expandedId === p.id ? null : p.id; }
  function onRowKey(e, p) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (e.target.closest('button, input, a')) return;
    e.preventDefault();
    toggle(p);
  }
  function move(p) {
    if (S.route !== 'map') navigate('map');
    moveShipTo(p);
  }
  function open(p) {
    S.currentPlanet = p;
    navigate('planet', { planet: p });
  }
</script>

{#if loading}
  <div class="section text-muted">LOADING PLANETS…</div>
{:else if error}
  <div class="section"><Alert type="err" msg={error} /></div>
{:else}
<div class="section myplanets-view-section">
  <div class="card-title">MY PLANETS</div>
  <div class="form-group leaderboard-search-group myplanets-search-group">
    <input class="myplanets-screen-search" type="search" bind:value={query} autocomplete="off" placeholder="Search planet...">
  </div>
  <div class="myplanets-screen-list">
      {#if planets.length}
        <div class="myplanets-summary-grid">
          <div class="myplanets-summary-tile">
            <span class="myplanets-summary-label">Owned planets</span>
            <strong>{fmtNumber(planets.length)}</strong>
          </div>
          <div class="myplanets-summary-tile">
            <span class="myplanets-summary-label">Average stability</span>
            <strong>{fmtNumber(avgStability.toFixed(1))}/5</strong>
          </div>
        </div>
      {/if}
      {#if !filtered.length}
        <div class="empty-muted myplanets-empty">{planets.length ? 'NO PLANETS FOUND' : 'NO PLANETS'}</div>
      {:else}
        <div class="myplanets-card-list">
          {#each filtered as p (p.id)}
            {@const stability = Math.max(0, Math.min(5, Number(p.stability || 0)))}
            {@const bio = bioTotal(p)}
            {@const atmo = climateValue(p, 'atmosphere')}
            {@const temp = climateValue(p, 'temperature')}
            <!-- svelte-ignore a11y_no_noninteractive_element_to_interactive_role a11y_no_static_element_interactions -->
            <article class="myplanets-card map-myplanets-row item-row-actionable" class:is-expanded={expandedId === p.id}
              role="button" tabindex="0" aria-expanded={expandedId === p.id} title="Toggle planet details"
              on:click={(e) => { if (!e.target.closest('button')) toggle(p); }} on:keydown={(e) => onRowKey(e, p)}>
              <div class="myplanets-card-main">
                <div class="myplanets-planet-name" aria-label={p.name}>
                  <BallSwatch color={p.ball_color || 'red'} cls="myplanets-production-ball" />
                  <span class="myplanets-planet-name-text">{p.name}</span>
                  <span class="chip chip-accent myplanets-name-tag">Level {fmtNumber(Number(p.level || 0))}</span>
                  {#if p.is_capital}<span class="chip chip-warn myplanets-name-tag myplanets-capital-chip"><Icon name="capital" /> Capital</span>{/if}
                </div>
                <div class="myplanets-card-badges">
                  {#if canMove(p, $shipStore)}
                    <button class="btn btn-sm myplanets-move-btn" type="button" aria-label="Move ship to {p.name}" title="Move ship here"
                      on:click={() => move(p)}><Icon name="ship" /><span>Move Here</span></button>
                  {:else}
                    <span class="btn btn-sm myplanets-location-chip {isHere(p, $shipStore) ? 'is-here' : ''}" role="status">{isHere(p, $shipStore) ? 'YOU ARE HERE' : 'No route'}</span>
                  {/if}
                  <span class="inventory-item-expand-indicator myplanets-expand-indicator" aria-hidden="true">▾</span>
                </div>
              </div>

              <div class="myplanets-row-details" aria-label="Planet details">
                <div class="myplanets-card-stats" aria-label="Planet stats">
                  <div class="myplanets-stat">
                    <span>Stability</span><strong>{fmtNumber(stability)}/5</strong>
                    <em class="myplanets-positive-meter"><i style="width:{progress(stability, 5)}%"></i></em>
                  </div>
                  <div class="myplanets-stat">
                    <span>Biology</span><strong>{fmtNumber(bio)}/25</strong>
                    <em class="myplanets-positive-meter"><i style="width:{progress(bio, 25)}%"></i></em>
                  </div>
                  <div class="myplanets-stat myplanets-climate-stat">
                    <span><Icon name="atmo" /> Atmosphere</span><strong>{fmtNumber(atmo)}</strong>
                    <em class="myplanets-climate-meter"><i style="width:{progress(atmo, 100)}%;background:{climateColor(atmo)}"></i></em>
                  </div>
                  <div class="myplanets-stat myplanets-climate-stat">
                    <span><Icon name="temp" /> Temperature</span><strong>{fmtNumber(temp)}</strong>
                    <em class="myplanets-climate-meter"><i style="width:{progress(temp, 100)}%;background:{climateColor(temp)}"></i></em>
                  </div>
                </div>
                <div class="myplanets-card-actions">
                  <button class="btn btn-sm myplanets-open-btn" type="button" on:click={() => open(p)}>Open</button>
                </div>
              </div>
            </article>
          {/each}
        </div>
      {/if}
  </div>
</div>
{/if}
