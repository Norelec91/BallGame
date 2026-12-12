<script>
  // Ship screen — ported from app-ship.js. The Svelte component fully OWNS the ship route and its SSE
  // 'ship' updates (the vanilla app-ship.js is no longer loaded), so there is no DOM fight. Static
  // structure (command, vitals, modules) is Svelte markup; the imperative subsystems are reused from
  // app-core (inventory inline menus, stance button, combat preview/result modals, ETA timer) and the
  // energy projection runs on a per-component timer (projection.js), as the vanilla vitals timer did.
  import { onMount, onDestroy, tick } from 'svelte';
  import {
    S, RT, api, errorMessage, withBtn, showTopAlert,
    loadShip, getShipInventory, getShip,
    shipVisuallyTraveling, shipAtPlanet, shipEtaSecs, shipDestName, eta, serverNowEpoch,
    GAME, getShipOrbitPlanet, navigate, onSSEEvent, ballQty,
    openAttackPreviewModal, openAttackResultModal,
    fmtNumber, playerColor,
  } from '../lib/app-core.js';
  import { shipEnergyRatePerSec, projectShipEnergy } from '../lib/projection.js';
  import { sStore, mutateSilently } from './store.js';
  import InventoryList from './InventoryList.svelte';
  import Icon from './ui/Icon.svelte';
  import BallSwatch from './ui/BallSwatch.svelte';
  import Alert from './ui/Alert.svelte';
  import Row from './ui/Row.svelte';
  import StanceButton from './ui/StanceButton.svelte';
  import CostLabel from './ui/CostLabel.svelte';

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
      effectiveTerraform: s.effective_terraform ?? 0, terraformLevel: Number(s.terraform?.bonus ?? s.effective_terraform ?? 0), batteryCapacity: s.battery_capacity ?? 0,
      generatorProduction: s.generator_production ?? 0, idleConsumption: s.energy_consumption_idle ?? 0, movingConsumption: s.energy_consumption_moving ?? 0,
    };
  }
  // Mirrors game/economy.terraform_step_energy.
  const terraformStepEnergy = (level) => Math.max(Number(GAME.TERRAFORM_ENERGY_MIN || 1),
    Number(GAME.TERRAFORM_ENERGY_COST || 0) - Number(GAME.TERRAFORM_ENERGY_DISCOUNT_PER_LEVEL || 0) * Math.max(0, level - 1));
  const modulePrimaryEffect = (slot, stats) => ({
    generator: { label: 'Generation', value: `${f(stats.generatorProduction)}/s` },
    battery: { label: 'Capacity', value: f(stats.batteryCapacity) },
    engine: { label: 'Ship speed', value: f(stats.engineSpeed) },
    terraform: { label: 'Energy per step', value: f(terraformStepEnergy(stats.terraformLevel)) },
    weapon: { label: 'Attack', value: f(stats.effectiveAtk) },
    shields: { label: 'Defense', value: f(stats.effectiveDef) },
    sensors: { label: 'Sensors', value: f(stats.effectiveSensors) },
    cloaking: { label: 'Cloak', value: f(stats.effectiveCloaking) },
  }[slot] || { label: 'Output', value: '0' });
  function moduleBonusRows(slot, item, stats) {
    const rows = [
      { ...modulePrimaryEffect(slot, stats), tone: 'primary' },
      { color: GAME.MODULE_UPGRADE_BALL?.[slot] || 'red', label: 'Level', value: `${f(item.bonus || 0)} / ${f(GAME.MAX_MODULE_BONUS)}` },
    ];
    return rows;
  }

  // ── component state ──
  // Own ship: the view tracks the global `$ship` store (like the Topbar), so an app-wide S.ship reload
  // (e.g. the boot-level 'ship' SSE handler) flows into the view with no manual rebind. Inspect mode sets
  // `s` directly from the fetched foreign ship instead — the reactive sync below is own-mode only.
  const shipStore = sStore('ship');
  const playerStore = sStore('player');
  const planetsStore = sStore('planets');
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

  // ── waypoints / jump ──
  let wpModalOpen = false;
  let wpItems = [];
  let wpLoading = false;
  let wpError = '';
  let wpBusy = false;
  let nowSec = Math.floor(Date.now() / 1000);
  $: jumpReady = Number(s?.jump_ready_epoch_seconds || 0);
  $: jumpCharging = jumpReady > nowSec;
  $: jumpRemain = Math.max(0, jumpReady - nowSec);
  $: jumpCooldownLeft = Math.max(0, Number(s?.jump_cooldown_until || 0) - nowSec);
  // Attack stamina, mirroring game/stamina.py: charges come back one per ATTACK_CHARGE_SECS.
  $: atkMax = Number(GAME.ATTACK_CHARGES_MAX || 3);
  $: atkSecs = Number(GAME.ATTACK_CHARGE_SECS || 1200);
  $: atkPending = Math.max(0, Number(s?.attack_recharged_at || 0) - nowSec);
  $: atkCharges = Math.max(0, atkMax - Math.ceil(atkPending / atkSecs));
  $: atkNext = atkPending ? ((atkPending - 1) % atkSecs) + 1 : 0;
  $: atkTone = atkCharges === 0 ? 'blocking' : atkCharges < atkMax ? 'limiting' : 'ready';
  const fmtCountdown = (secs) => { const m = Math.floor(secs / 60), r = secs % 60; return m > 0 ? `${m}m ${r}s` : `${r}s`; };

  // Mirror the global ship store into the view and re-anchor the energy interpolation on each new snapshot.
  // Own mode only; inspect mode keeps its fetched foreign ship in `s`. Nested mutations (the vitals timer's
  // S.ship.energy) don't notify the store, so this never re-fires from its own interpolation.
  $: if (!readOnly && $shipStore) { s = $shipStore; startVitalsTimer(); }

  async function openWaypoints() {
    wpModalOpen = true; wpError = ''; wpLoading = true;
    try { wpItems = await api('GET', '/waypoints'); }
    catch (e) { wpError = errorMessage(e, 'Unable to load waypoints'); }
    finally { wpLoading = false; }
  }
  function closeWaypoints() { wpModalOpen = false; }
  async function reloadWaypoints() { try { wpItems = await api('GET', '/waypoints'); } catch { /* keep list */ } }
  async function jumpTo(nodeId, name) {
    if (wpBusy || !S.ship?.id) return;
    // A jump is instant and cannot be cancelled, so a stray tap must not move the ship.
    if (!window.confirm(`Jump to ${name || 'this waypoint'}? The jump is instant.`)) return;
    wpBusy = true;
    try {
      await api('POST', `/ships/${S.ship.id}/jump`, { node_id: nodeId });
      await loadShip();
      wpModalOpen = false;
      RT.recenterOnShip = true;   // an instant jump has already landed: centre the map on the ship
      navigate('map');   // a charged jump (JUMP_CHARGE_SECS > 0) finalizes + recenters there
    }
    catch (e) { showTopAlert('err', errorMessage(e)); }
    finally { wpBusy = false; }
  }
  async function cancelJump() {
    if (!S.ship?.id) return;
    try { await api('POST', `/ships/${S.ship.id}/jump/cancel`); await loadShip(); }
    catch (e) { showTopAlert('err', errorMessage(e)); }
  }
  async function deleteWaypoint(id) {
    try { await api('DELETE', `/waypoints/${id}`); await reloadWaypoints(); }
    catch (e) { showTopAlert('err', errorMessage(e)); }
  }

  $: traveling = s ? shipVisuallyTraveling(s) : false;
  $: vit = s ? vitalsDiag(s, holdUsed) : null;
  $: mstats = s ? moduleDiag(s) : null;
  $: modules = s ? MODULE_SLOT_ORDER.map((slot) => ({ slot, label: MODULE_SLOT_LABELS[slot], item: s[slot] })) : [];
  $: energyMax = Math.max(0, s?.battery_capacity ?? 0);
  $: energyPctLive = energyMax > 0 ? Math.min(100, Math.round((energyNow / energyMax) * 100)) : 0;
  $: atOwnPlanet = !!(s && $playerStore && $planetsStore?.some((pl) => pl.owner_id === $playerStore.id && shipAtPlanet(s, pl)));
  $: repairCost = s ? (s.repair_cost ?? 0) * (atOwnPlanet ? 1 : 2) : 0;
  $: destLabel = s ? (shipDestName(s) || 'Unclaimed planet') : '';
  $: moduleActive = (slot) => slot === 'generator' || slot === 'battery' || (mstats && mstats.powered);

  // ── 3D modular ship paperdoll (procedural viewer on the shared WebGL stage; window API from
  // stage/ship-viewer.js, mirroring the planet globe). The slot is a transparent "hole" so the stage
  // shows through; the loadout re-skins the sockets reactively as modules/power change. Own ship only.
  let viewerSlot;
  let _shipViewerMounted = false;
  // Circular level gauge around the ship (mirrors the planet completion ring): level / max → ring angle.
  const shipMaxLevel = Number(GAME.MAX_SHIP_LEVEL) || 6;
  const levelStyle = (ship) => {
    const lvl = Math.max(0, Math.min(shipMaxLevel, Number(ship?.level || 0)));
    return `--ship-level-angle:${Math.round((lvl / shipMaxLevel) * 360)}deg;`;
  };
  function buildLoadout(ship) {
    const lo = {};
    for (const slot of MODULE_SLOT_ORDER) {
      const item = ship?.[slot];
      lo[slot] = item
        ? { present: true, bonus: Number(item.bonus || 0),
            powered: moduleActive(slot) }
        : { present: false };
    }
    return lo;
  }
  $: syncShipViewer(viewerSlot, s, mstats);
  function syncShipViewer(slot, ship, _stats) {
    if (readOnly || !slot || !ship) return;
    if (typeof window === 'undefined' || !window.initShipViewer) return;
    const lo = buildLoadout(ship);
    if (!_shipViewerMounted) {
      const ownerColor = playerColor(readOnly ? (ship.owner_id ?? null) : S.player?.id);
      window.initShipViewer(slot, lo, { onPick: (sl) => openModuleModal(sl), ownerColor });
      _shipViewerMounted = true;
    } else window.updateShipViewer(lo);
  }

  // ── energy projection timer ──
  let energyNow = 0;
  let _timer = null;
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
      // Write the interpolated energy back to the mirror SILENTLY: with deep-reactive S a normal
      // S.ship.energy = … would notify $ship every 2s and churn every subscriber + restart this timer.
      if (S.ship?.id === s.id) mutateSilently('ship', (sh) => { if (sh) sh.energy = Math.round(energyNow); });
    }, 2000);
  }

  function computeAux() {
    holdUsed = holdItems.reduce((t, i) => t + (i.quantity || 0), 0);
    shipBalls = ballQty(holdItems, GAME.SHIP_BALL_COLOR || 'gray');   // ship upgrades + repairs
    const capital = S.planets.find((p) => p.is_capital && p.owner_id === S.player?.id) || S.planets.find((p) => p.owner_id === S.player?.id);
    prodRate = capital ? Number(capital.level || 0) + 1 : 1;
    S.shipBalls = shipBalls; S.prodRate = prodRate; S.shipHoldUsed = holdUsed; S.shipOrbitPlanetId = orbitPlanet?.id ?? null;
  }

  async function loadOwn() {
    await loadShip();
    if (!S.ship) { s = null; loading = false; return; }
    holdItems = await getShipInventory(S.ship.id);
    orbitPlanet = await getShipOrbitPlanet(S.ship);
    computeAux();
    loading = false;
  }

  async function loadInspect() {
    try {
      s = await getShip(inspect.shipId);   // unified endpoint; server returns the redacted recon view
    } catch (e) {
      error = errorMessage(e, 'This ship is no longer in sensor range.');
      loading = false;
      return;
    }
    ownerName = s.owner?.username || inspect.ownerName || inspect.shipName || 'Unknown';
    loading = false;
    await tick();
  }

  // ── actions ──
  async function refreshAfterAction() {
    // Refresh only the hold (the 'ship' payload omits inventory); vitals/modules track the $ship store.
    holdItems = await getShipInventory(S.ship.id);
    orbitPlanet = await getShipOrbitPlanet(S.ship);
    computeAux();
    // The hold modal's <InventoryList> reacts to holdItems; no imperative re-render needed.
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

  // ── rename ──
  function startRename() { renameValue = s.name; renaming = true; }
  async function saveRename() {
    const name = renameValue.trim();
    if (!name || name === s.name) { renaming = false; return; }
    try {
      await api('PUT', `/ships/${s.id}`, { name });
      S.ship.name = name;   // deep-reactive S notifies $ship on this nested write → view + Topbar update
      renaming = false;
    } catch (e) { showTopAlert('err', errorMessage(e)); renaming = false; }
  }

  // ── module info modal ──
  // The modal keeps only the slot; item, stats and upgrade rows derive from the live ship, so an
  // in-place upgrade (which reloads $ship) refreshes the open modal.
  function openModuleModal(slot) {
    if (!s?.[slot]) return;
    moduleModal = { slot, label: MODULE_SLOT_LABELS[slot] || slot };
  }
  function closeModuleModal() { moduleModal = null; }
  $: modalItem = moduleModal && s ? s[moduleModal.slot] : null;
  $: modalRows = modalItem ? moduleBonusRows(moduleModal.slot, modalItem, moduleDiag(s)) : [];

  // ── in-place module upgrade: one level at a time, paid in the slot's own ball colour ──
  // Mirrors game/economy.module_upgrade_cost: base x factor^(target-1), rounded like Python's round()
  // (the values are integers or .5 with an even neighbour, so Math.round agrees).
  const moduleUpgradeCost = (target) => (target <= 0 ? 0
    : Math.round(GAME.MODULE_UPGRADE_BASE_COST * Math.pow(GAME.MODULE_UPGRADE_FACTOR, target - 1)));
  $: upgradeRow = (!readOnly && modalItem) ? (() => {
    const level = Math.max(0, Number(modalItem.bonus || 0));
    const color = GAME.MODULE_UPGRADE_BALL?.[moduleModal.slot] || 'red';
    const maxed = level >= GAME.MAX_MODULE_BONUS;
    const cost = maxed ? 0 : moduleUpgradeCost(level + 1);
    return { color, level, maxed, cost, have: ballQty(holdItems, color) };
  })() : null;
  let upgradeBusy = false;
  async function upgradeModule(row) {
    if (upgradeBusy || row.maxed || !moduleModal) return;
    if (row.have < row.cost) { closeModuleModal(); return goToLoadBalls(); }
    upgradeBusy = true;
    try { await shipAction('POST', `/ships/${S.ship.id}/upgrade-mounted-module`, { slot: moduleModal.slot }); }
    finally { upgradeBusy = false; }
  }

  // ── cargo hold modal ──
  let holdLoading = false;
  let holdError = '';
  // Transfer target for the hold's <InventoryList> (unload into the orbited planet). Recomputes when
  // the hold refreshes (holdItems) so it tracks orbit changes.
  $: holdPlanetId = (holdItems, orbitPlanet?.id ?? null);
  const holdHandlers = {
    equip: (itemId) => shipAction('POST', `/ships/${S.ship.id}/equip`, { item_id: itemId }),
    use: async (itemId) => {
      try {
        const r = await api('POST', `/ships/${S.ship.id}/use-item`, { item_id: itemId });
        if (r?.kind === 'terminal' && r.session_token) {
          // A terminal item: open the external-service chat view instead of just toasting.
          S.terminal = { session_token: r.session_token, name: r.terminal_name || 'TERMINAL' };
          navigate('terminal-chat');
          return;
        }
        await loadShip(); await refreshAfterAction();
      }
      catch (e) { showTopAlert('err', errorMessage(e)); }
    },
    destroy: async (instanceId, quantity) => {
      try { await api('POST', `/ships/${S.ship.id}/destroy-item`, { instance_id: instanceId, quantity }); await loadShip(); await refreshAfterAction(); }
      catch (e) { showTopAlert('err', errorMessage(e)); }
    },
  };
  async function openHold() {
    if (!S.ship?.id) return;
    holdModalOpen = true;
    holdError = '';
    holdLoading = true;
    try { holdItems = await getShipInventory(S.ship.id); computeAux(); }
    catch (e) { holdError = errorMessage(e, 'Unable to load cargo manifest'); }
    finally { holdLoading = false; }
  }
  function closeHold() { holdModalOpen = false; }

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

  // Owner name → player profile (like the planet view's owner link).
  function openOwnerProfile() {
    const ownerId = readOnly ? s?.owner_id : S.player?.id;
    if (ownerId == null) return;
    const username = readOnly ? (ownerName || s?.owner?.username) : S.player?.username;
    navigate('player-profile', { player_id: ownerId, username: username || undefined });
  }

  // ── lifecycle ──
  let _nowTimer = null;
  onMount(() => {
    if (readOnly) loadInspect(); else loadOwn();
    _nowTimer = setInterval(() => { nowSec = serverNowEpoch(); }, 1000);
  });
  // After an inline transfer in the hold modal, refresh ship + hold (mirrors S.onTransferComplete).
  S.onTransferComplete = () => { if (!readOnly) refreshAfterAction(); };

  const offShip = onSSEEvent('ship', (data) => {
    if (readOnly || !S.ship?.id) return;
    // S.ship freshness (vitals/modules/energy) is handled reactively via the $ship store above; here we
    // only refresh the hold inventory — which the 'ship' payload doesn't carry — when it actually changed.
    const holdUnknown = data?.hold_used == null;
    const holdChanged = !holdUnknown && data.hold_used !== (S.shipHoldUsed ?? 0);
    if (holdUnknown || holdChanged || holdModalOpen) refreshAfterAction().catch(() => {});
  });

  onDestroy(() => {
    stopTimer();
    if (_nowTimer) clearInterval(_nowTimer);
    offShip && offShip();
    if (S.onTransferComplete) S.onTransferComplete = null;
    if (_shipViewerMounted && typeof window !== 'undefined' && window.destroyShipViewer) window.destroyShipViewer();
    _shipViewerMounted = false;
  });
</script>

{#if loading}
  <div class="section text-muted">LOADING SHIP…</div>
{:else if error}
  <div class="section"><Alert type="err" msg={error} /></div>
{:else if !s}
  <div class="section text-muted">NO SHIP FOUND</div>
{:else}
  <div class="section" id="ship-command">
    {#if !readOnly}<div class="ship-viewer" bind:this={viewerSlot} style={levelStyle(s)} role="img" aria-label="Ship level {s.level} of {shipMaxLevel}" title="Ship level {s.level}/{shipMaxLevel}"></div>{/if}
    <!-- command -->
    <div class="row">
      <span class="entity-name ship-title-inline">
        {#if readOnly}
          <span class="ship-title-name">{s.name}</span>
        {:else if renaming}
          <span class="rename-inline-editor">
            <input class="rename-input" type="text" maxlength="32" bind:value={renameValue} use:focusSelect
              on:keydown={(e) => { if (e.key === 'Enter') saveRename(); else if (e.key === 'Escape') renaming = false; }}>
            <button class="btn btn-primary btn-icon rename-control rename-ok" on:click={saveRename}><Icon name="ok" /></button>
            <button class="btn btn-ghost btn-icon rename-control rename-cancel" on:click={() => (renaming = false)}><Icon name="close" /></button>
          </span>
        {:else}
          <span class="ship-title-name">
            <span id="ship-name-label">{s.name}</span>
            <button class="btn btn-ghost btn-icon icon-button" title="Rename" on:click={startRename}><Icon name="edit" /></button>
          </span>
        {/if}
      </span>
    </div>
    <div class="planet-badges-row">
      <span class="chip chip-accent" id="ship-level-chip">Level {f(s.level)}</span>
    </div>
    <Row label="Owner">
      {#if (readOnly ? s.owner_id : S.player?.id) != null}
        <button class="btn btn-ghost owner-profile-btn planet-owner-name-link" class:text-self={!readOnly || s.owner_id === S.player?.id} on:click={openOwnerProfile}>{readOnly ? (ownerName || 'Unknown') : S.player.username}</button>
      {:else}
        {readOnly ? (ownerName || 'Unknown') : S.player.username}
      {/if}
    </Row>
    {#if readOnly}
      <Row label="Status">{traveling ? 'In transit' : 'Docked'}</Row>
    {:else if traveling}
      <Row label="Destination">{destLabel}</Row><Row label="ETA">{(nowSec, eta(shipEtaSecs(s)))}</Row>
    {/if}

    <!-- vitals -->
    <div class="vitals-steps">
      <div class="vitals-step is-{vit.hullTone}">
        <div class="bio-health-top"><span><Icon name="ship" /> Hull</span></div>
        <div class="bio-health-count" id="vitals-hull-count">{f(s.hp)} / {f(s.hull)}</div>
        <div class="bio-health-meter"><span id="vitals-hull-meter" style="width:{vit.hpPct}%"></span></div>
        {#if !readOnly && repairCost > 0}
          <button class="btn btn-ghost btn-sm btn-full repair-action-btn" style="margin-top:6px" on:click={doRepair}><Icon name="repair" /> REPAIR <CostLabel n={repairCost} have={shipBalls} color={GAME.SHIP_BALL_COLOR} /></button>
        {/if}
      </div>
      {#if !readOnly}
        <div class="vitals-step is-{vit.energyTone}" id="ship-energy-card">
          <div class="bio-health-top"><span><Icon name="battery" /> Energy</span></div>
          <div class="bio-health-count" id="vitals-energy-count">{f(Math.round(energyNow))} / {f(energyMax)}</div>
          <div class="bio-health-meter"><span id="vitals-energy-meter" style="width:{energyPctLive}%"></span></div>
        </div>
        <div class="vitals-step is-{atkTone}" id="ship-attacks-card">
          <div class="bio-health-top"><span><Icon name="attack" /> Attacks</span></div>
          <div class="bio-health-count">{atkCharges} / {atkMax}{#if atkNext > 0} · next in {fmtCountdown(atkNext)}{/if}</div>
          <div class="bio-health-meter"><span style="width:{Math.round((atkCharges / (atkMax || 1)) * 100)}%"></span></div>
          <div class="text-muted" style="font-size:11px;margin-top:4px">Each attack or conquest: 1 charge + {Math.round(Number(GAME.ATTACK_ENERGY_BATTERY_FRACTION ?? 0.5) * 100)}% battery</div>
        </div>
        <button type="button" class="vitals-step vitals-hold-card is-{vit.holdTone}" aria-haspopup="dialog" aria-label="Manage cargo hold" on:click={openHold}>
          <div class="hold-card-shell"><div class="hold-card-main">
            <div class="bio-health-top"><span><Icon name="load" /> Cargo Hold</span></div>
            <div class="bio-health-count{holdUsed > s.hold ? ' hold-over' : ''}">{f(holdUsed)} / {f(s.hold)} units</div>
            <div class="bio-health-meter"><span style="width:{vit.holdPct}%"></span></div>
          </div></div>
        </button>
      {/if}
    </div>

    {#if !readOnly && s.upgrade_cost != null}
      <button class="btn btn-ghost btn-full" id="ship-upgrade" on:click={doUpgrade}><Icon name="upgrade" /> Upgrade <CostLabel n={s.upgrade_cost} have={shipBalls} color={GAME.SHIP_BALL_COLOR} /></button>
    {/if}
    {#if !readOnly}
      <button class="btn btn-ghost btn-full" id="ship-waypoints-btn" style="margin-top:8px" aria-haspopup="dialog" on:click={openWaypoints}>
        <Icon name="map" /> Waypoints{#if jumpCharging} — Jumping {fmtCountdown(jumpRemain)}{/if}
      </button>
      <div><StanceButton style="margin-top:8px" /></div>
    {/if}
  </div>

  {#if readOnly}
    <div class="section">
      <div class="card-title secondary-title">ATTACK</div>
      <button class="btn btn-danger btn-full" type="button" on:click={doInspectAttack}><Icon name="attack" /> Attack</button>
      <div><StanceButton style="margin-top:8px" /></div>
    </div>
  {/if}

  <div class="section" id="ship-modules">
    <div class="card-title secondary-title">INSTALLED MODULES</div>
    <div class="module-grid">
      {#each modules as m (m.slot)}
        {#if !m.item}
          <div class="module-card module-empty">
            <div class="module-head"><span class="module-title"><Icon name={moduleIcon(m.slot)} /> <span class="module-slot">{m.label}</span></span></div>
            <div class="module-name"><span>Not installed</span></div>
          </div>
        {:else}
          <!-- svelte-ignore a11y_no_noninteractive_element_to_interactive_role a11y_no_static_element_interactions -->
          <div class="module-card module-card-compact" role="button" tabindex="0" aria-label={m.label} title={m.label}
            on:click={(e) => { if (!e.target.closest('button')) openModuleModal(m.slot); }}
            on:keydown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && !e.target.closest('button')) { e.preventDefault(); openModuleModal(m.slot); } }}>
            <div class="module-head">
              <span class="module-title"><Icon name={moduleIcon(m.slot)} /> <span class="module-slot">{m.label}</span></span>
            </div>
            <div class="module-head-meta module-status-row">
              <span class="chip {moduleActive(m.slot) ? 'chip-powered' : 'chip-offline'}" title={moduleActive(m.slot) ? 'POWERED' : 'UNPOWERED'}>{moduleActive(m.slot) ? 'POWERED' : 'UNPOWERED'}</span>
              <span class="chip chip-accent module-bonus">+{f(m.item.bonus)}</span>
            </div>
            <div class="module-name"><span>{moduleDisplayName(m.item)}</span></div>
          </div>
        {/if}
      {/each}
    </div>
  </div>

  <!-- module info modal (hidden if the module is unequipped meanwhile) -->
  {#if moduleModal && modalItem}
    <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
    <div class="rts-modal attack-preview-modal open" on:click={(e) => { if (e.currentTarget === e.target) closeModuleModal(); }}>
      <div class="rts-modal-box" role="dialog" aria-modal="true">
        <div class="rts-modal-header">
          <div class="rts-modal-title"><span class="rts-modal-title-text">{moduleModal.label}</span></div>
          <button type="button" class="btn btn-ghost btn-icon rts-modal-close" aria-label="Close" on:click={closeModuleModal}><Icon name="close" /></button>
        </div>
        <div class="rts-modal-body">
          <div class="attack-preview-panel">
            <div class="attack-preview-target"><div class="module-name"><span>{moduleDisplayName(modalItem)}</span></div></div>
            {#each modalRows as r}
              <div class="attack-preview-stat"><span>{#if r.color}<BallSwatch color={r.color} cls="cost-ball" /> {/if}{r.label}</span><strong>{r.value}</strong></div>
            {/each}
          </div>
          {#if upgradeRow}
            <div class="module-upgrade-row">
              <span class="module-upgrade-label"><BallSwatch color={upgradeRow.color} cls="cost-ball" /> {upgradeRow.maxed ? `Lv ${upgradeRow.level}` : `Lv ${upgradeRow.level} → ${upgradeRow.level + 1}`}</span>
              {#if upgradeRow.maxed}
                <span class="chip">MAX</span>
              {:else}
                <button class="btn btn-ghost btn-sm module-upgrade" disabled={upgradeBusy} on:click={() => upgradeModule(upgradeRow)}>
                  <Icon name="upgrade" /> Upgrade <CostLabel n={upgradeRow.cost} have={upgradeRow.have} color={upgradeRow.color} />
                </button>
              {/if}
            </div>
          {/if}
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
          <button type="button" class="btn btn-ghost btn-icon rts-modal-close ship-hold-close-control" aria-label="Close" on:click={closeHold}><Icon name="close" /></button>
        </div>
        <div class="rts-modal-body ship-hold-modal-body">
          {#if holdLoading}
            <div class="text-muted">Loading cargo manifest...</div>
          {:else if holdError}
            <div class="alert alert-err">{holdError}</div>
          {:else}
            <InventoryList items={holdItems} source="ship" planetId={holdPlanetId} handlers={holdHandlers} />
          {/if}
        </div>
        <div class="rts-modal-compose">
          <div class="rts-modal-status" aria-live="polite">Capacity {f(holdUsed)} / {f(s.hold || 0)} units</div>
        </div>
      </div>
    </div>
  {/if}

  {#if wpModalOpen}
    <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
    <div class="rts-modal hold-modal open" on:click={(e) => { if (e.currentTarget === e.target) closeWaypoints(); }}>
      <div class="rts-modal-box" role="dialog" aria-modal="true">
        <div class="rts-modal-header">
          <div class="rts-modal-title"><span class="rts-modal-title-text">WAYPOINTS</span></div>
          <button type="button" class="btn btn-ghost btn-icon rts-modal-close" aria-label="Close" on:click={closeWaypoints}><Icon name="close" /></button>
        </div>
        <div class="rts-modal-body ship-hold-modal-body">
          {#if jumpCharging}
            <div class="waypoint-charging">
              <span><Icon name="ship" /> Jumping… {fmtCountdown(jumpRemain)}</span>
              <button class="btn btn-danger btn-sm" on:click={cancelJump}><Icon name="close" /> Cancel</button>
            </div>
          {/if}
          {#if wpLoading}
            <div class="text-muted">Loading…</div>
          {:else if wpError}
            <div class="alert alert-err">{wpError}</div>
          {:else if !wpItems.length}
            <div class="empty-muted">NO WAYPOINTS</div>
          {:else}
            <div class="inventory-table">
              {#each wpItems as w (w.id)}
                <div class="item-row">
                  <div class="inventory-item-main">
                    <span class="item-name"><span>{w.node_name || 'Unknown'}</span>{#if w.is_default}<span class="chip chip-accent" style="margin-left:6px">{w.id === 0 ? 'HOME' : 'HUB'}</span>{/if}</span>
                    <button class="btn btn-primary btn-sm" disabled={jumpCharging || wpBusy || jumpCooldownLeft > 0 || traveling} on:click={() => jumpTo(w.node_id, w.node_name)}><Icon name="ship" /> Jump</button>
                    {#if !w.is_default}<button class="btn btn-danger btn-sm btn-icon" aria-label="Delete waypoint" on:click={() => deleteWaypoint(w.id)}><Icon name="trash" /></button>{/if}
                  </div>
                </div>
              {/each}
            </div>
          {/if}
        </div>
      </div>
    </div>
  {/if}
{/if}
