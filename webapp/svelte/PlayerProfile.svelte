<script>
  // Public player profile screen — ported from the player-profile route in app-leaderboard.js. Shows a
  // player's worlds; for an NPC (negative id: Doronzo, TheConquister, Kio) it shows the current
  // player's standing instead, on a red->green meter that updates live from the npc_relationships SSE.
  import { onMount, onDestroy } from 'svelte';
  import { S, api, sortPlanets, fmtNumber, onSSEEvent } from '../lib/app-core.js';
  import Row from './ui/Row.svelte';
  import Icon from './ui/Icon.svelte';
  import CapitalBadge from './ui/CapitalBadge.svelte';

  export let player_id = undefined;
  export let username = undefined;

  const isNpc = Number(player_id) < 0;
  const isMe = S.player && player_id === S.player.id;

  let loading = true;
  let planets = [];
  let playerData = null;
  let rel = null;          // numeric relationship value (NPC only), updated live

  const clamp = (v) => Math.max(-100, Math.min(100, Number(v) || 0));
  // Relationship meter colour: red at -100, through yellow at 0, to green at +100.
  const relColor = (v) => `hsl(${Math.round((clamp(v) + 100) / 200 * 120)}, 70%, 45%)`;
  const relText = (v) => `${clamp(v) > 0 ? '+' : ''}${fmtNumber(clamp(v))}`;

  $: displayName = username || playerData?.username || 'Player';
  $: capital = planets.find((p) => p.is_capital);
  $: ascension = playerData?.ascension ?? (isMe ? S.player?.ascension : null);
  $: doronzoCount = playerData?.doronzo_planets_conquered ?? (isMe ? S.player?.doronzo_planets_conquered : null);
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
    {#if rel !== null}
      <div class="row"><span class="label">Relationship</span><span class="value">{relText(rel)}</span></div>
      <div class="bio-health-meter" style="margin-top:6px">
        <span style="width:{(clamp(rel) + 100) / 2}%;background:{relColor(rel)}"></span>
      </div>
    {/if}
  </div>

  {#if !isNpc && planets.length}
    <div class="section">
      <div class="card-title">Planets</div>
      {#each sortedPlanets as p}
        <div class="row">
          <span class="label">{p.name}{#if p.is_capital} <CapitalBadge full={false} />{/if}</span>
          <span class="value text-muted">Level {fmtNumber(p.level || 0)}</span>
        </div>
      {/each}
    </div>
  {/if}
{/if}
