<script>
  // Ship screen — ported from app-ship.js. The Svelte component fully OWNS the ship route and its SSE
  // 'ship' updates (the vanilla app-ship.js is no longer loaded), so there is no DOM fight. Static
  // structure (command, vitals, modules) is Svelte markup; the imperative subsystems are reused from
  // app-core (inventory inline menus, stance button, combat preview/result modals, ETA timer) and the
  // energy projection runs on a per-component timer (projection.js), as the vanilla vitals timer did.
  import { onMount, onDestroy, tick } from 'svelte';
  import {
    S, api, errorMessage, el, withBtn, showTopAlert, alert_,
    loadShip, getShipInventory, getReconShip, renderItemList,
    shipVisuallyTraveling, shipAtPlanet, shipEtaSecs, shipDestName, esc, row, etaRow,
    startEtaTimer, GAME, wireInventoryItemMenus, getShipOrbitPlanet, navigate, onSSEEvent,
    updateTopbarShipStats, rtsIcon, ballColorSwatch, ballQty,
    openAttackPreviewModal, openAttackResultModal, stanceButtonHtml, wireStanceButton,
    refreshMissionObjective, fmtNumber, onboardingIsComplete,
  } from '../app-core.js';
  import { shipEnergyRatePerSec, projectShipEnergy } from '../projection.js';

  export let inspect = null;   // { shipId, myShipId, ownerName, shipName } when inspecting a foreign ship

  const readOnly = !!inspect;

  // ── cost helpers (from app-ship.js) ──
  const f = fmtNumber;
  const costOnly = (n, color = 'red') => `<span class="action-cost">(${f(n)} ${ballColorSwatch(color, 'cost-ball')})</span>`;
  function costOrLoad(n, have, color = 'red') {
    if ((have ?? 0) >= n) return costOnly(n, color);
    return `<span class="action-cost cost-load">(LOAD ${f(n - (have ?? 0))} ${ballColorSwatch(color, 'cost-ball')})</span>`;
  }

  const MODULE_SLOT_ORDER = ['generator', 'battery', 'engine', 'terraform', 'weapon', 'shields', 'sensors', 'cloaking'];
  const MODULE_SLOT_LABELS = { generator: 'Generator', battery: 'Battery', engine: 'Engine', terraform: 'Terraformer', weapon: 'Weapon', shields: 'Shields', sensors: 'Sensors', cloaking: 'Cloaking' };
  const OVERVOLTABLE_SLOTS = new Set(['weapon', 'shields', 'sensors', 'cloaking', 'engine', 'terraform']);
  const moduleIcon = (slot) => ({ generator: 'generator', battery: 'battery', terraform: 'atmo', weapon: 'weapon', shields: 'shield', engine: 'engine', sensors: 'sensor', cloaking: 'cloak' }[slot] || 'gear');
  // Focus + select the rename field on open (mirrors the vanilla inline editor).
  const focusSelect = (node) => { node.focus(); node.select?.(); };
  const moduleDisplayName = (item) => String(item?.name || '').replace(/\s+\([^)]*\)(?=\s*(?:\d+\b|$))/g, '').trim();

  function vitalsDiag(s, holdUsed) {
    const hpPct = Math.round((s.hp / (s.hull || 1)) * 100);
    const hullTone = hpPct < 30 ? 'blocking' : hpPct < 70 ? 'limiting' : 'ready';
    const energyMax = Math.max(0, s.battery_capacity ?? 0);
    const hasBattery = !!s.battery;
    const energyPct = hasBattery && energyMax > 0 ? Math.min(100, Math.round(((s.energy || 0) / energyMax) * 100)) : 0;
    const energyTone = !hasBattery ? 'waiting' : energyPct < 10 ? 'blocking' : energyPct < 40 ? 'limiting' : 'ready';
    const holdPct = Math.min(100, Math.round((holdUsed / (s.hold || 1)) * 100));
    const holdTone = holdPct > 90 ? 'blocking' : holdPct > 70 ? 'limiting' : 'ready';
    return { hpPct, hullTone, energyPct, hasBattery, energyMax, energyTone, holdPct, holdTone };
  }
  function moduleDiag(s) {
    return {
      powered: !!s.powered, effectiveAtk: s.effective_attack ?? 0, effectiveDef: s.effective_defense ?? 0,
      engineSpeed: s.engine_speed ?? 0, effectiveSensors: s.effective_sensors ?? 0, effectiveCloaking: s.effective_cloaking ?? 0,
      effectiveTerraform: s.effective_terraform ?? 0, batteryCapacity: s.battery_capacity ?? 0,
      generatorProduction: s.generator_production ?? 0, idleConsumption: s.energy_consumption_idle ?? 0, movingConsumption: s.energy_consumption_moving ?? 0,
    };
  }
  const modulePrimaryEffect = (slot, stats) => ({
    generator: { label: 'Generation', value: `${f(stats.generatorProduction)}/s` },
    battery: { label: 'Capacity', value: f(stats.batteryCapacity) },
    engine: { label: 'Ship speed', value: f(stats.engineSpeed) },
    terraform: { label: 'Terraform', value: f(stats.effectiveTerraform) },
    weapon: { label: 'Attack', value: f(stats.effectiveAtk) },
    shields: { label: 'Defense', value: f(stats.effectiveDef) },
    sensors: { label: 'Sensors', value: f(stats.effectiveSensors) },
    cloaking: { label: 'Cloak', value: f(stats.effectiveCloaking) },
  }[slot] || { label: 'Output', value: '0' });
  function moduleBonusRows(slot, item, stats) {
    const yellow = Math.max(0, Number(item.bonus_yellow || 0)), orange = Math.max(0, Number(item.bonus_orange || 0));
    const blue = Math.max(0, Number(item.bonus_blue || 0)), green = Math.max(0, Number(item.bonus_green || 0));
    const greenPct = Math.round(green * (GAME.MODULE_GREEN_MULTIPLIER_PER_BONUS || 0) * 100);
    const bluePct = Math.round(blue * (GAME.MODULE_BLUE_OVERCLOCK_PER_BONUS || 0) * 100);
    const rows = [
      { ...modulePrimaryEffect(slot, stats), tone: 'primary' },
      { labelHtml: `${ballColorSwatch('red', 'cost-ball')} Base`, value: `+${f(item.bonus || 0)}` },
    ];
    if (yellow > 0) rows.push({ labelHtml: `${ballColorSwatch('yellow', 'cost-ball')} Efficiency`, value: `-${f(yellow)} energy` });
    if (green > 0) rows.push({ labelHtml: `${ballColorSwatch('green', 'cost-ball')} Amplifier`, value: `+${f(greenPct)}% output` });
    if (orange > 0) rows.push({ labelHtml: `${ballColorSwatch('orange', 'cost-ball')} Speed`, value: `+${f(orange)} movement` });
    if (blue > 0) rows.push({ labelHtml: `${ballColorSwatch('blue', 'cost-ball')} Overclock`, value: `+${f(bluePct)}% output, +${f(blue)} strain` });
    if (item.exceptional) rows.push({ label: 'Quality', value: 'Exceptional' });
    return rows;
  }

  // ── component state ──
  let s = null;
  let loading = true;
  let error = '';
  let ownerName = '';
  let holdItems = [];
  let holdUsed = 0;
  let shipBalls = 0;
  let prodRate = 1;
  let orbitPlanet = null;

  let renaming = false;
  let renameValue = '';
  let moduleModal = null;     // { slot, item, stats }
  let holdModalOpen = false;
  let holdItemsEl;            // bound container for the cargo manifest

  $: traveling = s ? shipVisuallyTraveling(s) : false;
  $: vit = s ? vitalsDiag(s, holdUsed) : null;
  $: mstats = s ? moduleDiag(s) : null;
  $: modules = s ? MODULE_SLOT_ORDER.map((slot) => ({ slot, label: MODULE_SLOT_LABELS[slot], item: s[slot] })) : [];
  $: energyMax = Math.max(0, s?.battery_capacity ?? 0);
  $: energyPctLive = energyMax > 0 ? Math.min(100, Math.round((energyNow / energyMax) * 100)) : 0;
  $: atOwnPlanet = !!(s && S.planets?.some((p) => p.owner_id === S.player?.id && shipAtPlanet(s, p)));
  $: repairCost = s ? (s.repair_cost ?? 0) * (atOwnPlanet ? 1 : 2) : 0;
  $: destLabel = s ? (shipDestName(s) || 'Unclaimed planet') : '';
  $: moduleActive = (slot) => slot === 'generator' || slot === 'battery' || (mstats && mstats.powered);

  // ── energy projection timer ──
  let energyNow = 0;
  let _timer = null;
  let _energyWaitQueued = false;
  function stopTimer() { if (_timer) { clearInterval(_timer); _timer = null; } }
  function startVitalsTimer() {
    stopTimer();
    if (!s || readOnly) return;
    const moving = shipVisuallyTraveling(s) && !s.paused_epoch_seconds;
    const rate = shipEnergyRatePerSec(s, moving);
    const cap = Math.max(0, s.battery_capacity ?? 0);
    const t0 = Date.now();
    const e0 = Number(s.energy || 0);
    energyNow = e0;
    if (cap <= 0) return;
    _timer = setInterval(() => {
      energyNow = projectShipEnergy(e0, rate, t0, cap, Date.now());
      if (S.ship?.id === s.id) { S.ship.energy = Math.round(energyNow); updateTopbarShipStats(); }
      if (S.missionObjective?.action === 'ship') {
        const req = Number(S.missionObjective.energyWait?.requiredEnergy || 0);
        if (req > 0 && energyNow >= req && !_energyWaitQueued) {
          _energyWaitQueued = true;
          refreshMissionObjective().catch((e) => console.warn('refreshMissionObjective:', e)).finally(() => { _energyWaitQueued = false; });
        }
      }
    }, 2000);
  }

  function computeAux() {
    holdUsed = holdItems.reduce((t, i) => t + (i.quantity || 0), 0);
    shipBalls = ballQty(holdItems, 'red');
    const capital = S.planets.find((p) => p.is_capital && p.owner_id === S.player?.id) || S.planets.find((p) => p.owner_id === S.player?.id);
    prodRate = capital ? Number(capital.stability || 0) + 1 : 1;
    S.shipBalls = shipBalls; S.prodRate = prodRate; S.shipHoldUsed = holdUsed; S.shipOrbitPlanetId = orbitPlanet?.id ?? null;
  }

  async function loadOwn() {
    await loadShip();
    if (!S.ship) { s = null; loading = false; return; }
    holdItems = await getShipInventory(S.ship.id);
    orbitPlanet = await getShipOrbitPlanet(S.ship);
    s = S.ship;
    computeAux();
    loading = false;
    await tick();
    startVitalsTimer();
    rewireStance();
    if (traveling) startEtaTimer(s.final_arrival_epoch_seconds || s.arrival_epoch_seconds);
  }

  async function loadInspect() {
    try {
      s = await getReconShip(inspect.myShipId, inspect.shipId);
    } catch (e) {
      error = errorMessage(e, 'This ship is no longer in sensor range.');
      loading = false;
      return;
    }
    ownerName = s.owner?.username || inspect.ownerName || inspect.shipName || 'Unknown';
    loading = false;
    await tick();
    rewireStance();
  }

  function rewireStance() {
    if (readOnly) wireStanceButton('ship-stance-btn', 'ship-stance-label');
    else wireStanceButton('own-ship-stance-btn', 'own-ship-stance-label');
  }
  $: if (s) rewireStance();   // refresh stance label on every ship snapshot change

  // ── actions ──
  async function refreshAfterAction() {
    holdItems = await getShipInventory(S.ship.id);
    orbitPlanet = await getShipOrbitPlanet(S.ship);
    s = S.ship;
    computeAux();
    await tick();
    startVitalsTimer();
    if (holdModalOpen) renderHold();
  }
  async function shipAction(method, path, body) {
    try {
      await api(method, path, body);
      await loadShip();
      await refreshAfterAction();
    } catch (e) {
      showTopAlert('err', errorMessage(e));
    }
  }
  async function goToLoadBalls() {
    const planet = await getShipOrbitPlanet(S.ship).catch(() => null);
    navigate(planet ? 'planet' : 'map', planet ? { planet } : undefined);
  }
  function doUpgrade() {
    if (shipBalls < s.upgrade_cost) return goToLoadBalls();
    shipAction('POST', `/ships/${S.ship.id}/upgrade`, null);
  }
  function doRepair() {
    if (shipBalls < repairCost) return goToLoadBalls();
    shipAction('POST', `/ships/${S.ship.id}/repair`, null);
  }
  function unequip(slot) { closeModuleModal(); shipAction('POST', `/ships/${S.ship.id}/equip`, { slot }); }
  function overvolt(slot) {
    const turnOn = !(S.ship && S.ship[`overvolt_${slot}`]);
    shipAction('POST', `/ships/${S.ship.id}/overvolt`, { slot, on: turnOn });
  }

  // ── rename ──
  function startRename() { renameValue = s.name; renaming = true; }
  async function saveRename() {
    const name = renameValue.trim();
    if (!name || name === s.name) { renaming = false; return; }
    try {
      await api('PUT', `/ships/${s.id}`, { name });
      s.name = name; s = s;
      if (S.ship) S.ship.name = name;
      renaming = false;
    } catch (e) { showTopAlert('err', errorMessage(e)); renaming = false; }
  }

  // ── module info modal ──
  function openModuleModal(slot) {
    if (!onboardingIsComplete()) return;   // suppressed during scripted onboarding
    const item = s?.[slot];
    if (!item) return;
    moduleModal = { slot, item, label: MODULE_SLOT_LABELS[slot] || slot, rows: moduleBonusRows(slot, item, moduleDiag(s)) };
  }
  function closeModuleModal() { moduleModal = null; }

  // ── cargo hold modal ──
  async function openHold() {
    if (!S.ship?.id) return;
    holdModalOpen = true;
    await tick();
    renderHold(true);
  }
  function closeHold() { holdModalOpen = false; }
  async function renderHold(reload = false) {
    if (!holdItemsEl) return;
    if (reload) {
      holdItemsEl.innerHTML = '<div class="text-muted">Loading cargo manifest...</div>';
      try {
        holdItems = await getShipInventory(S.ship.id);
        computeAux();
      } catch (e) {
        holdItemsEl.innerHTML = `<div class="alert alert-err">${esc(errorMessage(e, 'Unable to load cargo manifest'))}</div>`;
        return;
      }
    }
    holdItemsEl.innerHTML = renderItemList(holdItems, 'ship', S.shipOrbitPlanetId);
    wireInventoryItemMenus(holdItemsEl, {
      equip: (itemId) => shipAction('POST', `/ships/${S.ship.id}/equip`, { item_id: itemId }),
      use: async (itemId) => {
        try { await api('POST', `/ships/${S.ship.id}/use-item`, { item_id: itemId }); await loadShip(); await refreshAfterAction(); }
        catch (e) { showTopAlert('err', errorMessage(e)); }
      },
      destroy: async (instanceId, quantity) => {
        try { await api('POST', `/ships/${S.ship.id}/destroy-item`, { instance_id: instanceId, quantity }); await loadShip(); await refreshAfterAction(); }
        catch (e) { showTopAlert('err', errorMessage(e)); }
      },
    });
  }

  // ── inspect attack ──
  function doInspectAttack() {
    if (!inspect.myShipId) { showTopAlert('err', 'No ship available'); return; }
    openAttackPreviewModal(s, async (confirmBtn) => {
      await withBtn(confirmBtn, async () => {
        const r = await api('POST', `/ships/${inspect.myShipId}/attack-ship`, { target_ship_id: s.id, stance: S.ship?.stance || 'defensive' });
        await loadShip();
        openAttackResultModal(r, s.name || 'target');
      });
    });
  }

  // ── lifecycle ──
  onMount(() => { if (readOnly) loadInspect(); else loadOwn(); });
  // After an inline transfer in the hold modal, refresh ship + hold (mirrors S.onTransferComplete).
  S.onTransferComplete = () => { if (!readOnly) refreshAfterAction(); };

  const offShip = onSSEEvent('ship', (data) => {
    if (readOnly || !S.ship?.id) return;
    const holdUnknown = data?.hold_used == null;
    const holdChanged = !holdUnknown && data.hold_used !== (S.shipHoldUsed ?? 0);
    if (holdUnknown || holdChanged || holdModalOpen) { refreshAfterAction().catch(() => {}); }
    else { s = S.ship; startVitalsTimer(); }
  });

  onDestroy(() => {
    stopTimer();
    offShip && offShip();
    if (S.onTransferComplete) S.onTransferComplete = null;
  });
</script>

{#if loading}
  <div class="section text-muted">LOADING SHIP…</div>
{:else if error}
  <div class="section">{@html alert_('err', error)}</div>
{:else if !s}
  <div class="section text-muted">NO SHIP FOUND</div>
{:else}
  <div class="section" id="ship-command">
    <!-- command -->
    <div class="row">
      <span class="entity-name ship-title-inline">
        {#if readOnly}
          <span class="ship-title-name">{s.name}</span>
        {:else if renaming}
          <span class="rename-inline-editor">
            <input class="rename-input" type="text" maxlength="32" bind:value={renameValue} use:focusSelect
              on:keydown={(e) => { if (e.key === 'Enter') saveRename(); else if (e.key === 'Escape') renaming = false; }}>
            <button class="btn btn-primary btn-icon rename-control rename-ok" on:click={saveRename}>{@html rtsIcon('ok')}</button>
            <button class="btn btn-ghost btn-icon rename-control rename-cancel" on:click={() => (renaming = false)}>{@html rtsIcon('close')}</button>
          </span>
        {:else}
          <span class="ship-title-name">
            <span id="ship-name-label">{s.name}</span>
            <button class="btn btn-ghost btn-icon icon-button" title="Rename" on:click={startRename}>{@html rtsIcon('edit')}</button>
          </span>
        {/if}
      </span>
      <span class="chip chip-accent">Level {f(s.level)}</span>
    </div>
    {@html row('Owner', readOnly ? esc(ownerName || 'Unknown') : S.player.username)}
    {#if readOnly}
      {@html row('Status', traveling ? 'In transit' : 'Docked')}
    {:else if traveling}
      {@html row('Destination', destLabel)}{@html etaRow(shipEtaSecs(s))}
    {/if}

    <!-- vitals -->
    <div class="vitals-steps">
      <div class="vitals-step is-{vit.hullTone}">
        <div class="bio-health-top"><span>{@html rtsIcon('ship')} Hull</span></div>
        <div class="bio-health-count" id="vitals-hull-count">{f(s.hp)} / {f(s.hull)}</div>
        <div class="bio-health-meter"><span id="vitals-hull-meter" style="width:{vit.hpPct}%"></span></div>
        {#if !readOnly && repairCost > 0}
          <button class="btn btn-ghost btn-sm repair-action-btn" style="margin-top:6px" on:click={doRepair}>{@html rtsIcon('repair')} {@html costOrLoad(repairCost, shipBalls)}</button>
        {/if}
      </div>
      {#if !readOnly}
        <div class="vitals-step is-{vit.energyTone}" id="ship-energy-card">
          <div class="bio-health-top"><span>{@html rtsIcon('battery')} Energy</span></div>
          <div class="bio-health-count" id="vitals-energy-count">{f(Math.round(energyNow))} / {f(energyMax)}</div>
          <div class="bio-health-meter"><span id="vitals-energy-meter" style="width:{energyPctLive}%"></span></div>
        </div>
        <button type="button" class="vitals-step vitals-hold-card is-{vit.holdTone}" aria-haspopup="dialog" aria-label="Manage cargo hold" on:click={openHold}>
          <div class="hold-card-shell"><div class="hold-card-main">
            <div class="bio-health-top"><span>{@html rtsIcon('load')} Cargo Hold</span></div>
            <div class="bio-health-count{holdUsed > s.hold ? ' hold-over' : ''}">{f(holdUsed)} / {f(s.hold)} units</div>
            <div class="bio-health-meter"><span style="width:{vit.holdPct}%"></span></div>
          </div></div>
        </button>
      {/if}
    </div>

    {#if !readOnly && s.upgrade_cost != null}
      <button class="btn btn-ghost btn-full" id="ship-upgrade" on:click={doUpgrade}>{@html rtsIcon('upgrade')} Upgrade {@html costOrLoad(s.upgrade_cost, shipBalls)}</button>
    {/if}
    {#if !readOnly}
      <div>{@html stanceButtonHtml('own-ship-stance-btn', 'own-ship-stance-label', 'margin-top:8px')}</div>
    {/if}
  </div>

  {#if readOnly}
    <div class="section">
      <div class="card-title secondary-title">ATTACK</div>
      <button class="btn btn-danger btn-full" type="button" on:click={doInspectAttack}>{@html rtsIcon('attack')} Attack</button>
      <div>{@html stanceButtonHtml('ship-stance-btn', 'ship-stance-label')}</div>
    </div>
  {/if}

  <div class="section" id="ship-modules">
    <div class="card-title secondary-title">INSTALLED MODULES</div>
    <div class="module-grid">
      {#each modules as m (m.slot)}
        {#if !m.item}
          <div class="module-card module-empty">
            <div class="module-head"><span class="module-title">{@html rtsIcon(moduleIcon(m.slot))} <span class="module-slot">{m.label}</span></span></div>
            <div class="module-name"><span>Not installed</span></div>
          </div>
        {:else}
          {@const ovPct = Math.round(Number(GAME.OVERVOLT_OUTPUT_BONUS || 0) * 100)}
          {@const ovStrain = Math.max(0, Number(GAME.OVERVOLT_STRAIN_PER_BONUS || 0) * Number(m.item.bonus || 0))}
          {@const isOv = !!s[`overvolt_${m.slot}`]}
          <!-- svelte-ignore a11y_no_noninteractive_element_to_interactive_role a11y_no_static_element_interactions -->
          <div class="module-card module-card-compact" role="button" tabindex="0" aria-label={m.label} title={m.label}
            on:click={(e) => { if (!e.target.closest('button')) openModuleModal(m.slot); }}
            on:keydown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && !e.target.closest('button')) { e.preventDefault(); openModuleModal(m.slot); } }}>
            <div class="module-head">
              <span class="module-title">{@html rtsIcon(moduleIcon(m.slot))} <span class="module-slot">{m.label}</span></span>
              {#if (!readOnly && OVERVOLTABLE_SLOTS.has(m.slot)) || !readOnly}
                <span class="module-badge-actions">
                  {#if !readOnly && OVERVOLTABLE_SLOTS.has(m.slot)}
                    <button class="btn btn-sm btn-icon module-overvolt{isOv ? ' is-on' : ''}" aria-pressed={isOv}
                      title="Overvolt: +{ovPct}% output for +{f(ovStrain)}/s energy" on:click|stopPropagation={() => overvolt(m.slot)}>OV</button>
                  {/if}
                  {#if !readOnly}
                    <button class="btn btn-danger btn-sm btn-icon module-unequip" title="Unequip" on:click|stopPropagation={() => unequip(m.slot)}>{@html rtsIcon('close')}</button>
                  {/if}
                </span>
              {/if}
            </div>
            <div class="module-head-meta module-status-row">
              {#if isOv}<span class="chip chip-overvolt" title="Overvolted">OVERVOLTED</span>{/if}
              <span class="chip {moduleActive(m.slot) ? 'chip-powered' : 'chip-offline'}" title={moduleActive(m.slot) ? 'POWERED' : 'UNPOWERED'}>{moduleActive(m.slot) ? 'POWERED' : 'UNPOWERED'}</span>
              <span class="chip chip-accent module-bonus">+{f(m.item.bonus)}</span>
            </div>
            <div class="module-name"><span>{moduleDisplayName(m.item)}</span></div>
          </div>
        {/if}
      {/each}
    </div>
  </div>

  <!-- module info modal -->
  {#if moduleModal}
    <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
    <div class="rts-modal attack-preview-modal open" on:click={(e) => { if (e.currentTarget === e.target) closeModuleModal(); }}>
      <div class="rts-modal-box" role="dialog" aria-modal="true">
        <div class="rts-modal-header">
          <div class="rts-modal-title"><span class="rts-modal-title-text">{moduleModal.label}</span></div>
          <button type="button" class="btn btn-ghost btn-icon rts-modal-close" aria-label="Close" on:click={closeModuleModal}>{@html rtsIcon('close')}</button>
        </div>
        <div class="rts-modal-body">
          <div class="attack-preview-panel">
            <div class="attack-preview-target"><div class="module-name"><span>{moduleDisplayName(moduleModal.item)}</span></div></div>
            {#each moduleModal.rows as r}
              <div class="attack-preview-stat"><span>{@html r.labelHtml || esc(r.label)}</span><strong>{r.value}</strong></div>
            {/each}
          </div>
        </div>
      </div>
    </div>
  {/if}

  <!-- cargo hold modal -->
  {#if holdModalOpen}
    <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
    <div class="rts-modal hold-modal open" on:click={(e) => { if (e.currentTarget === e.target) closeHold(); }}>
      <div class="rts-modal-box" role="dialog" aria-modal="true">
        <div class="rts-modal-header">
          <div class="rts-modal-title"><span class="rts-modal-title-text">CARGO HOLD</span></div>
          <button type="button" class="btn btn-ghost btn-icon rts-modal-close ship-hold-close-control" aria-label="Close" on:click={closeHold}>{@html rtsIcon('close')}</button>
        </div>
        <div class="rts-modal-body ship-hold-modal-body" bind:this={holdItemsEl}></div>
        <div class="rts-modal-compose">
          <div class="rts-modal-status" aria-live="polite">Capacity {f(holdUsed)} / {f(s.hold || 0)} units</div>
        </div>
      </div>
    </div>
  {/if}
{/if}
