<script>
  // Attack-ship combat list — ported from registerCombatScreen('attack-ship') in app-planet.js. Lists
  // enemy ships detected in the current node and runs the shared attack preview/result modals.
  import { onMount } from 'svelte';
  import {
    S, api, esc, loadShip, withBtn, getDetectedShips, ownerName, fmtNumber,
    openAttackPreviewModal, openAttackResultModal,
  } from '../lib/app-core.js';
  import Icon from './ui/Icon.svelte';

  export let planet = null;

  let loading = true;
  let targets = [];

  onMount(async () => {
    const detected = S.ship?.id ? await getDetectedShips(S.ship.id) : [];
    targets = detected
      .map((entry) => ({ ...entry.ship, _tier: entry.tier || 'intel' }))
      .filter((s) => s.id !== S.ship?.id && (!planet?.node_id || s.current_node_id === planet.node_id));
    loading = false;
  });

  function attack(target) {
    openAttackPreviewModal(target, async (confirmBtn) => {
      await withBtn(confirmBtn, async () => {
        const r = await api('POST', `/ships/${S.ship.id}/attack-ship`, { target_ship_id: target.id, stance: S.ship.stance || 'defensive' });
        await loadShip();
        openAttackResultModal(r, target.name || 'target');
      });
    });
  }
</script>

{#if loading}
  <div class="section text-muted">LOADING TARGETS…</div>
{:else if !targets.length}
  <div class="section text-muted">NO ENEMY SHIPS IN ORBIT</div>
{:else}
  <div class="section"><div class="card-title"><Icon name="attack" /> Attack ship</div></div>
  {#each targets as s (s.id)}
    <div class="card combat-target-card" style="margin:8px 14px">
      <div class="card-title">{s.name}</div>
      <div class="card-sub">HP: {fmtNumber(s.hp)}/{fmtNumber(s.hull)} · Owner: {ownerName(s) || '?'}</div>
      <button class="btn btn-danger btn-full" on:click={() => attack(s)}><Icon name="attack" /> Attack</button>
    </div>
  {/each}
{/if}
