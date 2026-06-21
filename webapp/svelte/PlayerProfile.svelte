<script>
  // Public player profile screen — ported from the player-profile route in app-leaderboard.js. Shows a
  // player's worlds; for an NPC (negative id: Doronzo, TheConquister, Kio) it shows the current
  // player's standing instead, on a red->green meter that updates live from the npc_relationships SSE.
  import { onMount, onDestroy } from 'svelte';
  import { S, api, sortPlanets, fmtNumber, onSSEEvent, showTopAlert, errorMessage } from '../lib/app-core.js';
  import { sStore } from './store.js';
  import Row from './ui/Row.svelte';
  import Icon from './ui/Icon.svelte';
  import CapitalBadge from './ui/CapitalBadge.svelte';

  export let player_id = undefined;
  export let username = undefined;

  const player = sStore('player');   // live, so own ascension/doronzo count update while viewing your profile
  const isNpc = Number(player_id) < 0;
  const isMe = S.player && player_id === S.player.id;

  let loading = true;
  let planets = [];
  let playerData = null;
  let rel = null;          // numeric relationship value (NPC only), updated live
  let titles = [];         // titles this player holds: [{ title_id, text, created_at, obtained_at }]
  let catalog = [];        // owner-only: catalog of existing titles to pick from
  let pickText = '';       // owner-only: selected existing title (the <select>)
  let assignText = '';     // owner-only: new title text to create
  let myFaction = null;    // the viewer's faction panel, to gate the "Invite to faction" action
  let inviting = false;

  // The viewer can invite this player when they lead a faction and the target is an inviteable human
  // (a real player, not self, not already in any faction).
  $: canInvite = !!(myFaction?.is_leader && !isNpc && !isMe && playerData && !playerData.faction_id);

  async function inviteToFaction() {
    if (!myFaction?.faction || inviting) return;
    inviting = true;
    try {
      await api('POST', `/factions/${myFaction.faction.id}/invite`, { player_id: Number(player_id) });
      showTopAlert('ok', `Invited ${displayName} to ${myFaction.faction.name}.`);
    } catch (e) { showTopAlert('err', errorMessage(e)); }
    finally { inviting = false; }
  }

  // The game owner can award/remove titles from any profile.
  const isGameOwner = !!(S.player?.is_admin || S.player?.is_owner);
  const titleDate = (sec) => new Date((Number(sec) || 0) * 1000).toLocaleDateString();

  async function refreshTitles() {
    try { titles = await api('GET', `/players/${player_id}/titles`); } catch { titles = []; }
  }
  // Assign a title by text — an existing one (from the select) or a new one (from the input).
  async function assignTitle(text) {
    const t = ((text ?? assignText) || '').trim();
    if (!t) return;
    try {
      await api('POST', `/players/${player_id}/titles`, { text: t });
      assignText = ''; pickText = '';
      await refreshTitles();
      try { catalog = await api('GET', '/titles/'); } catch { /* catalog refresh is best-effort */ }
    } catch (e) { showTopAlert('err', errorMessage(e)); }
  }
  async function removeTitle(titleId) {
    try { await api('DELETE', `/players/${player_id}/titles/${titleId}`); await refreshTitles(); }
    catch (e) { showTopAlert('err', errorMessage(e)); }
  }
  // Owner-only: delete the selected title from the CATALOG — it disappears from everyone who has it.
  async function deleteCatalogTitle() {
    const entry = catalog.find((c) => c.text === pickText);
    if (!entry) return;
    if (!window.confirm(`Delete the title "${entry.text}" from the catalog and from everyone who has it?`)) return;
    try {
      await api('DELETE', `/titles/${entry.id}`);
      pickText = '';
      try { catalog = await api('GET', '/titles/'); } catch { /* best-effort */ }
      await refreshTitles();   // this player may have held it
    } catch (e) { showTopAlert('err', errorMessage(e)); }
  }

  const clamp = (v) => Math.max(-100, Math.min(100, Number(v) || 0));
  // Relationship meter colour: red at -100, through yellow at 0, to green at +100.
  const relColor = (v) => `hsl(${Math.round((clamp(v) + 100) / 200 * 120)}, 70%, 45%)`;
  const relText = (v) => `${clamp(v) > 0 ? '+' : ''}${fmtNumber(clamp(v))}`;

  $: displayName = username || playerData?.username || 'Player';
  $: capital = planets.find((p) => p.is_capital);
  $: ascension = playerData?.ascension ?? (isMe ? $player?.ascension : null);
  $: doronzoCount = playerData?.doronzo_planets_conquered ?? (isMe ? $player?.doronzo_planets_conquered : null);
  $: sortedPlanets = sortPlanets(planets);

  onMount(async () => {
    try {
      const data = await api('GET', `/planets/?owner_id=${player_id}&limit=500`);
      planets = data.planets || [];
    } catch { /* planets are optional for profile view */ }
    try {
      playerData = await api('GET', `/players/${player_id}`);
    } catch { /* ascension optional */ }
    if (isNpc && S.player) {
      try {
        const relData = await api('GET', `/players/${S.player.id}/relationships`);
        const entry = (relData.relationships || []).find((r) => Number(r.npc_id) === Number(player_id));
        if (entry) rel = clamp(entry.value);
      } catch { /* relationship optional */ }
    }
    if (!isNpc) {
      await refreshTitles();
      if (isGameOwner) { try { catalog = await api('GET', '/titles/'); } catch { /* optional */ } }
      if (!isMe) { try { myFaction = await api('GET', '/factions/mine'); } catch { /* invite gate is optional */ } }
    }
    loading = false;
  });

  // Live relationship updates pushed after a hostile act; only relevant while an NPC profile is open.
  const off = onSSEEvent('npc_relationships', (data) => {
    if (!isNpc) return;
    const entry = (data?.relationships || []).find((r) => Number(r.npc_id) === Number(player_id));
    if (entry) rel = clamp(entry.value);
  });
  onDestroy(() => off && off());
</script>

{#if loading}
  <div class="section text-muted">LOADING PROFILE…</div>
{:else}
  <div class="section">
    <div class="card-title" style="margin-bottom:12px">
      {displayName}{#if isMe} <span class="text-self-sm">(you)</span>{/if}
    </div>
    <Row label="Planets">{fmtNumber(planets.length)}</Row>
    {#if capital}<Row label="Capital">{capital.name}</Row>{/if}
    {#if ascension !== null && ascension !== undefined}<Row label="Ascension"><Icon name="asc" /> {fmtNumber(ascension)}</Row>{/if}
    {#if doronzoCount !== null && doronzoCount !== undefined}<Row label="Doronzo planets">{fmtNumber(doronzoCount)}</Row>{/if}
    {#if !isNpc && playerData?.faction_name}<Row label="Faction">{playerData.faction_name} [{playerData.faction_tag}]</Row>{/if}
    {#if canInvite}
      <div class="row" style="border-bottom:none">
        <span class="label">Faction</span>
        <span class="value"><button class="btn btn-primary btn-sm" type="button" disabled={inviting} on:click={inviteToFaction}>Invite to faction</button></span>
      </div>
    {/if}
    {#if rel !== null}
      <div class="row" style="border-bottom:none"><span class="label">Relationship</span><span class="value">{relText(rel)}</span></div>
      <div class="bio-health-meter" style="margin-top:6px">
        <span style="width:{(clamp(rel) + 100) / 2}%;background:{relColor(rel)}"></span>
      </div>
    {/if}
  </div>

  {#if !isNpc && (titles.length || isGameOwner)}
    <div class="section">
      <div class="card-title">Titles</div>
      {#if titles.length}
        {#each titles as t (t.title_id)}
          <div class="row title-row">
            <span class="label">{t.text} ({titleDate(t.obtained_at)})</span>
            {#if isGameOwner}<span class="value text-muted"><button class="btn btn-danger btn-sm btn-icon" type="button" title="Remove title" aria-label="Remove title" on:click={() => removeTitle(t.title_id)}><Icon name="close" /></button></span>{/if}
          </div>
        {/each}
      {:else}
        <div class="row text-muted">No titles yet</div>
      {/if}
      {#if isGameOwner}
        <div style="display:flex;flex-direction:column;gap:6px;margin-top:8px">
          {#if catalog.length}
            <div style="display:flex;gap:6px">
              <select bind:value={pickText} style="flex:1;min-width:0">
                <option value="">— choose an existing title —</option>
                {#each catalog as c (c.id)}<option value={c.text}>{c.text}</option>{/each}
              </select>
              <button class="btn btn-primary" type="button" disabled={!pickText} on:click={() => assignTitle(pickText)}>Assign</button>
              <button class="btn btn-danger" type="button" disabled={!pickText} title="Delete from catalog (everyone loses it)" on:click={deleteCatalogTitle}>Delete</button>
            </div>
          {/if}
          <div style="display:flex;gap:6px">
            <input type="text" maxlength="255" placeholder="…or type a new title" autocomplete="off"
              bind:value={assignText} on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); assignTitle(); } }}>
            <button class="btn btn-primary" type="button" on:click={() => assignTitle()}>Add</button>
          </div>
        </div>
      {/if}
    </div>
  {/if}

  {#if !isNpc && planets.length}
    <div class="section">
      <div class="card-title">Planets</div>
      {#each sortedPlanets as p}
        <div class="row">
          <span class="label">{p.name}{#if p.is_capital}&nbsp;<CapitalBadge />{/if}</span>
          <span class="value text-muted">Level {fmtNumber(p.level || 0)}</span>
        </div>
      {/each}
    </div>
  {/if}
{/if}
