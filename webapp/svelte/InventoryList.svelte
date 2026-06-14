<script>
  // Inventory list with inline per-row actions — the Svelte port of app-core's renderItemList +
  // wireInventoryItemMenus (the last imperative subsystem). Used by the planet deposit (source
  // 'planet' → load) and the ship hold (source 'ship' → unload/equip/use). Cargo transfers and destroy
  // go straight to the API; after a transfer it calls S.onTransferComplete (the parent's refresh hook,
  // unchanged contract). Rows keep the data-* hooks (data-ball-color/-item-id/-transfer-direction) the
  // planet ball-production timer + onboarding still rely on. Only one row is expanded at a time.
  import { S, api, errorMessage, showTopAlert, fmtNumber, getPlanetInventory, getShipInventory } from '../lib/app-core.js';
  import { inventoryItemBallColor, inventoryItemDisplay } from '../lib/inventory-format.js';
  import Icon from './ui/Icon.svelte';
  import BallSwatch from './ui/BallSwatch.svelte';

  export let items = [];
  export let source = 'planet';        // 'planet' | 'ship'
  export let planetId = null;          // transfer target; null disables transfer
  export let handlers = {};            // { equip(instanceId), use(itemId), destroy(instanceId, qty) }

  const f = fmtNumber;
  const isLoad = source === 'planet';

  // ── pure derivations (mirrors app-core's inventory* helpers) ──
  const sumQty = (list, itemId = null) => (list || [])
    .filter(i => itemId == null || Number(i.item_id) === Number(itemId))
    .reduce((s, i) => s + Number(i.quantity || 0), 0);
  function destinationSpace() {
    if (source === 'planet') {
      if (!S.ship) return null;
      if (S.shipHoldTransferReady === false) return 0;
      return Math.max(0, Number(S.ship?.hold ?? 0) - Number(S.shipHoldUsed ?? 0));
    }
    if (!S.currentPlanet) return null;
    if (S.planetInventoryTransferReady === false) return 0;
    return Math.max(0, Number(S.currentPlanet?.ball_capacity ?? 0) - Number(S.planetInventorySummary?.total ?? 0));
  }
  function transferMax(item) {
    const qty = Math.max(0, Number(item?.quantity || 0));
    const space = destinationSpace();
    return Math.floor(Math.max(0, Math.min(qty, space ?? qty)));
  }
  const blockedReason = () => source === 'planet'
    ? (S.shipHoldTransferReady === false ? 'Cargo unavailable' : 'Cargo full')
    : (S.planetInventoryTransferReady === false ? 'Deposit unavailable' : 'Deposit full');

  // Onboarding load-balls target row: the guided beat needs the FULL harvest loaded (CLAIM_RED_BALL_COST)
  // for the objective to advance, so the transfer panel is pre-filled to the max — a single Load completes it.
  function isLoadTargetRow(item) {
    const o = S.missionObjective;
    if (!o || source !== 'planet' || typeof o.step !== 'string' || !o.step.endsWith('/4')) return false;
    const [kind, itemId, color] = String(o.action || '').split(':');
    if (kind !== 'load-balls') return false;
    return (!!itemId && String(item?.item_id) === itemId)
      || (!!color && inventoryItemBallColor(item?.name) === color)
      || (!itemId && !color);
  }

  function meta(item) {
    const tMax = transferMax(item);
    const hasTransferAction = !!planetId;
    const canTransfer = hasTransferAction && tMax > 0;
    const canEquip = source === 'ship' && item.type === 'module';
    const canUse = source === 'ship' && !!item.usable;
    const canDestroy = (source === 'ship' || source === 'planet') && Number(item.quantity || 0) > 0;
    return {
      tMax, hasTransferAction, canTransfer,
      transferDisabledReason: hasTransferAction && !canTransfer ? blockedReason() : '',
      canEquip, canUse, canDestroy,
      hasActions: hasTransferAction || canEquip || canUse || canDestroy,
      ballColor: inventoryItemBallColor(item.name),
      direction: isLoad ? 'load' : 'unload',
    };
  }

  // Sort: equipped modules first (ship), then usable, then quantity desc, then name (mirrors renderItemList).
  $: sorted = [...(items || [])].sort((a, b) => {
    const aEq = source === 'ship' && a.type === 'module' ? 1 : 0;
    const bEq = source === 'ship' && b.type === 'module' ? 1 : 0;
    if (bEq !== aEq) return bEq - aEq;
    const aUse = source === 'ship' && a.usable ? 1 : 0;
    const bUse = source === 'ship' && b.usable ? 1 : 0;
    if (bUse !== aUse) return bUse - aUse;
    const q = (b.quantity || 0) - (a.quantity || 0);
    if (q !== 0) return q;
    return String(a.name || '').localeCompare(String(b.name || ''));
  });

  // ── per-row inline state (one open at a time) ──
  let openId = null;       // item.id of the expanded row
  let panel = null;        // 'transfer' | 'destroy' | null (null = action buttons only)
  let tQty = '1';
  let dQty = '1';
  let tBusy = false;
  let dBusy = false;
  let maxBusy = false;

  const clampInt = (v, lo, hi) => Math.max(lo, Math.min(hi, parseInt(String(v).replace(/\D+/g, ''), 10) || lo));

  function toggleRow(item, m) {
    if (openId === item.id) { openId = null; panel = null; return; }
    openId = item.id; panel = null;
    // Onboarding load-balls: jump straight into the transfer panel on the guided row.
    if (isLoadTargetRow(item) && m.canTransfer) openTransfer(item, m);
  }
  function openTransfer(item, m) {
    if (!m.canTransfer) return;
    openId = item.id; panel = 'transfer';
    // Onboarding load-balls: pre-fill the FULL amount so one Load reaches the claim target and the
    // objective advances (otherwise the player loads a token amount and onboarding appears stuck).
    tQty = String(isLoadTargetRow(item) ? Math.max(1, m.tMax || 1) : Math.max(1, Math.min(5, m.tMax || 1)));
  }
  function openDestroy(item, m) {
    if (!m.canDestroy) return;
    openId = item.id; panel = 'destroy';
    dQty = String(Math.max(1, Math.min(5, Number(item.quantity || 1))));
  }

  async function refreshTransferMax(item) {
    if (!planetId || !S.ship?.id) return 0;
    const [planetItems, shipItems] = await Promise.all([getPlanetInventory(planetId), getShipInventory(S.ship.id)]);
    S.planetInventoryItems = planetItems;
    S.planetInventorySummary = { total: sumQty(planetItems) };
    if (source === 'planet') { S.shipHoldUsed = sumQty(shipItems); S.shipHoldTransferReady = true; }
    else { S.shipHoldUsed = sumQty(shipItems); S.planetInventoryTransferReady = true; }
    const srcList = source === 'planet' ? planetItems : shipItems;
    const sourceQty = sumQty(srcList, item.item_id);
    const space = destinationSpace();
    return Math.floor(Math.max(0, Math.min(sourceQty, space ?? sourceQty)));
  }

  async function tapMax(item) {
    maxBusy = true;
    try { tQty = String(Math.max(1, await refreshTransferMax(item) || 1)); }
    catch (e) { showTopAlert('err', errorMessage(e, 'Unable to refresh max quantity.')); }
    finally { maxBusy = false; }
  }

  async function confirmTransfer(item, m) {
    if (!m.canTransfer || tBusy) return;
    tBusy = true;
    try {
      const freshMax = await refreshTransferMax(item);
      if (freshMax <= 0) {
        panel = null; openId = null;
        showTopAlert('err', 'Nothing available to transfer.');
        if (S.onTransferComplete) await S.onTransferComplete();
        return;
      }
      const qty = Math.max(1, Math.min(freshMax, clampInt(tQty, 1, freshMax)));
      const path = m.direction === 'load' ? `/planets/${planetId}/load-item` : `/planets/${planetId}/unload-item`;
      await api('POST', path, { ship_id: S.ship.id, item_id: item.item_id, quantity: qty });
      panel = null; openId = null;
      if (S.onTransferComplete) await S.onTransferComplete();
    } catch (e) {
      showTopAlert('err', errorMessage(e));
    } finally { tBusy = false; }
  }

  async function confirmDestroy(item) {
    if (dBusy || !handlers.destroy) return;
    const qty = clampInt(dQty, 1, Number(item.quantity || 1));
    if (!item.id || qty <= 0) return;
    dBusy = true;
    try { await handlers.destroy(item.id, qty); panel = null; openId = null; }
    finally { dBusy = false; }
  }

  function doEquip(item) { openId = null; panel = null; if (handlers.equip) handlers.equip(item.id); }
  function doUse(item) { openId = null; panel = null; if (handlers.use) handlers.use(item.item_id); }
</script>

{#if !sorted.length}
  <div class="empty-muted">EMPTY INVENTORY</div>
{:else}
  <div class="inventory-table">
    <div class="inventory-head"><span>Item</span><span>Quantity</span></div>
    {#each sorted as item (item.id)}
      {@const m = meta(item)}
      {@const expanded = openId === item.id}
      {@const disp = inventoryItemDisplay(item.name)}
      <!-- svelte-ignore a11y_no_noninteractive_tabindex a11y_click_events_have_key_events a11y_no_static_element_interactions -->
      <div class="item-row inventory-item-row{m.hasActions ? ' item-row-actionable' : ''}"
        class:is-expanded={expanded}
        class:is-transfer-open={expanded && panel === 'transfer'}
        class:is-destroy-open={expanded && panel === 'destroy'}
        class:is-transfer-busy={expanded && panel === 'transfer' && tBusy}
        class:is-destroy-busy={expanded && panel === 'destroy' && dBusy}
        role={m.hasActions ? 'button' : undefined} tabindex={m.hasActions ? 0 : undefined}
        aria-expanded={m.hasActions ? (expanded ? 'true' : 'false') : undefined}
        title={m.hasActions ? 'Toggle item actions' : undefined}
        data-item-id={item.item_id} data-instance-id={item.id ?? ''}
        data-item-source={source} data-transfer-direction={m.hasTransferAction ? m.direction : undefined}
        data-can-transfer={m.canTransfer ? '1' : '0'} data-max={m.tMax} data-stack-qty={item.quantity}
        data-ball-color={m.ballColor || undefined}
        on:click={(e) => { if (m.hasActions && !e.target.closest('button,input,a')) toggleRow(item, m); }}
        on:keydown={(e) => { if (m.hasActions && (e.key === 'Enter' || e.key === ' ') && !e.target.closest('button,input,a')) { e.preventDefault(); toggleRow(item, m); } }}>
        <div class="inventory-item-main">
          <span class="item-name {m.ballColor ? 'item-name-ball' : ''}"><span>{disp.label}</span>{#if disp.ballColor}<BallSwatch color={disp.ballColor} cls="inventory-ball" />{/if}</span>
          {#if item.ship_slot === 'battery'}
            <span class="item-charge chip" title="Stored charge"><Icon name="battery" /> {f(Math.round(item.stored_energy || 0))}</span>
          {/if}
          <span class="item-qty">{f(item.quantity)}</span>
          {#if m.hasActions}<span class="inventory-item-expand-indicator" aria-hidden="true">▾</span>{/if}
        </div>

        {#if m.hasActions}
          <div class="inventory-inline-actions" aria-label="Item actions">
            {#if m.hasTransferAction && m.canTransfer}
              <button type="button" class="btn btn-primary btn-sm inventory-inline-action-btn" on:click|stopPropagation={() => openTransfer(item, m)}><Icon name={isLoad ? 'load' : 'unload'} /> {isLoad ? 'Load' : 'Unload'}</button>
            {:else if m.hasTransferAction}
              <button type="button" class="btn btn-ghost btn-sm inventory-inline-action-btn inventory-inline-action-disabled" disabled title={m.transferDisabledReason} aria-label={`${isLoad ? 'Load' : 'Unload'} unavailable: ${m.transferDisabledReason}`}><Icon name={isLoad ? 'load' : 'unload'} /> <span>{isLoad ? 'Load' : 'Unload'}</span><span class="inventory-action-note">{m.transferDisabledReason}</span></button>
            {/if}
            {#if m.canEquip}<button type="button" class="btn btn-primary btn-sm inventory-inline-action-btn" on:click|stopPropagation={() => doEquip(item)}><Icon name="tool" /> Equip</button>{/if}
            {#if m.canUse}<button type="button" class="btn btn-primary btn-sm inventory-inline-action-btn" on:click|stopPropagation={() => doUse(item)}><Icon name="ok" /> Use</button>{/if}
            {#if m.canDestroy}<button type="button" class="btn btn-danger btn-sm inventory-inline-action-btn" on:click|stopPropagation={() => openDestroy(item, m)}><Icon name="trash" /> Destroy</button>{/if}
          </div>
        {/if}

        {#if expanded && panel === 'transfer' && m.canTransfer}
          <div class="inventory-inline-transfer" aria-label="{isLoad ? 'Load' : 'Unload'} quantity">
            <div class="inventory-inline-transfer-row">
              <span class="inventory-inline-transfer-label">Quantity:</span>
              <input type="text" inputmode="numeric" class="inventory-inline-transfer-value" bind:value={tQty}
                aria-label="{isLoad ? 'Load' : 'Unload'} quantity"
                on:click|stopPropagation
                on:input={(e) => { const d = e.target.value.replace(/\D+/g, ''); if (d !== e.target.value) tQty = d; }}
                on:blur={() => tQty = String(clampInt(tQty, 1, m.tMax || 1))}
                on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); confirmTransfer(item, m); } }}>
              <button type="button" class="btn btn-ghost btn-sm inventory-qty-max" disabled={maxBusy} on:click|stopPropagation={() => tapMax(item)}>MAX</button>
            </div>
            <div class="inventory-inline-transfer-actions">
              <button type="button" class="btn btn-primary btn-sm inventory-transfer-confirm" on:click|stopPropagation={() => confirmTransfer(item, m)}><Icon name={isLoad ? 'load' : 'unload'} /> Confirm {isLoad ? 'Load' : 'Unload'}</button>
              <button type="button" class="btn btn-ghost btn-sm inventory-transfer-cancel" on:click|stopPropagation={() => { panel = null; }}>Cancel</button>
            </div>
          </div>
        {/if}

        {#if expanded && panel === 'destroy' && m.canDestroy}
          <div class="inventory-inline-destroy" aria-label="Destroy quantity">
            <div class="inventory-inline-transfer-row">
              <span class="inventory-inline-transfer-label">Quantity:</span>
              <input type="text" inputmode="numeric" class="inventory-inline-transfer-value" bind:value={dQty} aria-label="Destroy quantity"
                on:click|stopPropagation
                on:input={(e) => { const d = e.target.value.replace(/\D+/g, ''); if (d !== e.target.value) dQty = d; }}
                on:blur={() => dQty = String(clampInt(dQty, 1, Number(item.quantity || 1)))}
                on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); confirmDestroy(item); } }}>
              <button type="button" class="btn btn-ghost btn-sm inventory-qty-max" on:click|stopPropagation={() => dQty = String(Number(item.quantity || 1))}>MAX</button>
            </div>
            <div class="inventory-inline-transfer-actions">
              <button type="button" class="btn btn-danger btn-sm inventory-transfer-confirm" on:click|stopPropagation={() => confirmDestroy(item)}><Icon name="trash" /> <span>Destroy {clampInt(dQty, 1, Number(item.quantity || 1))}</span></button>
              <button type="button" class="btn btn-ghost btn-sm inventory-transfer-cancel" on:click|stopPropagation={() => { panel = null; }}>Cancel</button>
            </div>
          </div>
        {/if}
      </div>
    {/each}
  </div>
{/if}
