<script>
  // Forge screen: create usable "terminal" items (paid in purple balls) and manage the terminals you
  // created. Ship modules are no longer crafted here: they level up in place from the Ship tab.
  import { onMount } from 'svelte';
  import {
    S, api, loadShip, getShipInventory, showTopAlert, withBtn, errorMessage, ballQty, GAME, fmtNumber,
  } from '../lib/app-core.js';
  import BallSwatch from './ui/BallSwatch.svelte';

  const f = fmtNumber;

  let loading = true, noShip = false;
  let have = { purple: 0 };

  onMount(async () => {
    await loadShip();
    if (!S.ship) { noShip = true; loading = false; return; }
    const items = await getShipInventory(S.ship.id);
    have = { purple: ballQty(items, 'purple') };
    await loadMyTerminals();
    loading = false;
  });

  // ── Create usable item: a "terminal" that connects to a player-built external service ──
  const ITEM_COST = GAME.CREATE_USABLE_ITEM_COST;
  let itemName = '';
  let creatingItem = false;
  let createdToken = '';   // connection token to share with the external service (shown after creation)
  let createdName = '';
  async function createItem(e) {
    const nm = itemName.trim();
    if (!nm) { showTopAlert('err', 'Enter an item name'); return; }
    creatingItem = true;
    await withBtn(e.currentTarget, async () => {
      try {
        const r = await api('POST', `/ships/${S.ship.id}/create-item`, { name: nm });
        createdName = r.name; createdToken = r.token;
        itemName = '';
        have = { ...have, purple: Math.max(0, have.purple - (r.cost || 0)) };
        await loadMyTerminals();
        showTopAlert('ok', `Created ${r.name}`);
      } catch (err) { showTopAlert('err', errorMessage(err)); }
    });
    creatingItem = false;
  }
  async function copyToken(value) {
    try { await navigator.clipboard.writeText(value); showTopAlert('ok', 'Token copied'); }
    catch { showTopAlert('err', 'Could not copy'); }
  }

  // ── My terminals: manage the terminals you created (re-view/copy token, rotate, recreate) ──
  let myTerminals = [];
  async function loadMyTerminals() {
    try { const r = await api('GET', '/terminal/mine'); myTerminals = r.terminals || []; }
    catch { /* leave the list as-is on a transient failure */ }
  }
  async function rotateToken(t, e) {
    // Rotation overwrites the token; anything still polling with the old one stops authenticating.
    await withBtn(e.currentTarget, async () => {
      try {
        const r = await api('POST', `/terminal/${t.id}/rotate`);
        myTerminals = myTerminals.map((x) => (x.id === t.id ? { ...x, token: r.token } : x));
        showTopAlert('ok', `Token rotated for ${t.name}`);
      } catch (err) { showTopAlert('err', errorMessage(err)); }
    });
  }
  async function recreate(t, e) {
    // Recreating pays the cost again and adds another copy to the hold (same terminal/token).
    await withBtn(e.currentTarget, async () => {
      try {
        const r = await api('POST', `/ships/${S.ship.id}/create-item`, { name: t.name });
        have = { ...have, purple: Math.max(0, have.purple - (r.cost || 0)) };
        showTopAlert('ok', `Recreated ${r.name} (+1 in hold)`);
      } catch (err) { showTopAlert('err', errorMessage(err)); }
    });
  }
</script>

{#if loading}
  <div class="section text-muted">LOADING FORGE…</div>
{:else if noShip}
  <div class="section text-muted">NO SHIP FOUND</div>
{:else}
  <div class="section forge-section">
    <div class="card-title">CREATE USABLE ITEM</div>
    <div class="forge-card">
      <div class="forge-intro">
        <strong>Build a terminal that connects to an external service.</strong>
        <span>A usable item: from your ship hold, <em>Use</em> it to open a live text link to a player-built
          service (e.g. a textual minigame). Costs <BallSwatch color="purple" cls="cost-ball" /> {f(ITEM_COST)} purple balls.</span>
      </div>
      <div class="forge-module-grid">
        <div class="form-group">
          <label for="create-item-name">Name</label>
          <input id="create-item-name" type="text" bind:value={itemName} placeholder="Item name" maxlength="32">
        </div>
      </div>
      <div class="forge-ball-have">Available <BallSwatch color="purple" cls="cost-ball" /> {f(have.purple)} purple</div>
      <button class="btn btn-primary btn-full forge-primary-action" on:click={createItem} disabled={creatingItem}>CREATE ITEM</button>

      {#if createdToken}
        <div class="forge-total-box forge-bonus-ok">
          <div><strong>{createdName}</strong> created. Share this connection token with your external service:</div>
          <div class="terminal-token-row">
            <code class="terminal-token">{createdToken}</code>
            <button class="btn btn-ghost" type="button" on:click={() => copyToken(createdToken)}>COPY</button>
          </div>
        </div>
      {/if}
    </div>
  </div>

  {#if myTerminals.length}
    <div class="section forge-section">
      <div class="card-title">MY TERMINALS</div>
      <div class="forge-card">
        <div class="forge-intro">
          <span>The terminals you created. The token is the secret your external service uses to connect —
            keep it server-side. <strong>Rotate</strong> mints a new token (the old one stops working);
            <strong>Recreate</strong> pays the cost again and adds another copy to your ship hold.</span>
        </div>
        {#each myTerminals as t (t.id)}
          <div class="terminal-row">
            <div class="terminal-row-name"><strong>{t.name}</strong></div>
            <div class="terminal-token-row">
              <code class="terminal-token">{t.token}</code>
              <button class="btn btn-ghost" type="button" on:click={() => copyToken(t.token)}>COPY</button>
            </div>
            <div class="terminal-row-actions">
              <button class="btn btn-ghost" type="button" on:click={(e) => rotateToken(t, e)}>ROTATE TOKEN</button>
              <button class="btn btn-ghost" type="button" on:click={(e) => recreate(t, e)}>RECREATE ({f(ITEM_COST)} 🟣)</button>
            </div>
          </div>
        {/each}
      </div>
    </div>
  {/if}
{/if}

<style>
  .terminal-token-row { display: flex; align-items: center; gap: 8px; margin-top: 6px; }
  .terminal-token {
    flex: 1; min-width: 0; overflow-x: auto; white-space: nowrap;
    padding: 4px 8px; border-radius: 4px; background: rgba(0, 0, 0, 0.35);
    font-family: monospace; font-size: 0.85em;
  }
  .terminal-row { padding: 10px 0; border-top: 1px solid rgba(255, 255, 255, 0.08); }
  .terminal-row:first-of-type { border-top: 0; }
  .terminal-row-name { margin-bottom: 2px; }
  .terminal-row-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 6px; }
</style>
