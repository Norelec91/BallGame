<script>
  // Planet screen — ported from app-planet.js (the largest screen). Covers the owned/claimable view,
  // the enemy view (recon + conquer), the 3D viewer island, biology (climate terraform + biosphere
  // chain), the deposit modal, claim, conquer, rename, and the live ball-production and energy-gate
  // timers. The component fully OWNS the planet route and its SSE 'planet'/'ship' updates, so
  // app-planet.js is retired (nothing imported it). The persistent WebGL canvas lives in
  // planet-canvas.js; the inventory inline menus / combat modals are reused from app-core.
  import { onMount, onDestroy, tick } from 'svelte';
  import {
    S, api, errorMessage, ownerName, navigate,
    loadShip, shipAtPlanet, shipVisuallyTraveling, getShipOrbitPlanet, getShipInventory, getPlanetInventory,
    syncShipTravelAnimation,
    openConquerPreviewModal, openConquerResultModal,
    showTopAlert, BIO_TYPE_LABELS, onSSEEvent,
    refreshCurrentPlayer, ballQty, BALL_COLORS, playUiSound, GAME, fmtNumber,
  } from '../lib/app-core.js';
  import { projectPlanetNativeBalls } from '../lib/projection.js';
  import { inventoryItemBallColor } from '../lib/inventory-format.js';
  // Phase B: the engine owns the planet globe (it pauses the galaxy while a planet is dived). The HUD
  // drives it through dive()/updatePlanet()/surface() instead of the window.*PlanetViewer API directly.
  import { dive, updatePlanet, updateDivePlanet, surface } from '../lib/game-engine.js';
  import InventoryList from './InventoryList.svelte';
  import Icon from './ui/Icon.svelte';
  import BallSwatch from './ui/BallSwatch.svelte';
  import Alert from './ui/Alert.svelte';
  import Row from './ui/Row.svelte';
  import StanceButton from './ui/StanceButton.svelte';
  import CapitalBadge from './ui/CapitalBadge.svelte';
  import SanctuaryBadge from './ui/SanctuaryBadge.svelte';
  // The 3D globe renders on the shared WebGL stage (webgl-stage.js, via planet-viewer.js's window API)
  // into the .planet-viewer slot's rect — no per-screen canvas. The slot is a transparent "hole" in the
  // header card so the stage shows through.
  const viewerParams = (pl) => ({ planetId: pl.id, atmosphere: pl.atmosphere, temperature: pl.temperature, grass: pl.grass || 0, plants: pl.plants || 0, trees: pl.trees || 0, hue: pl.hue ?? null });

  export let planet = null;

  const f = fmtNumber;
  const _BIO_CHAIN = [
    { type: 'grass', attr: 'grass', namesAttr: 'grass_names', label: 'Grass', icon: 'grass' },
    { type: 'plant', attr: 'plants', namesAttr: 'plant_names', label: 'Plants', icon: 'plant' },
    { type: 'tree', attr: 'trees', namesAttr: 'tree_names', label: 'Trees', icon: 'tree' },
    { type: 'herbivore', attr: 'herbivores', namesAttr: 'herbivore_names', label: 'Herbivores', icon: 'herbivore' },
    { type: 'carnivore', attr: 'carnivores', namesAttr: 'carnivore_names', label: 'Carnivores', icon: 'carnivore' },
  ];
  const _BIO_ATTRS = {
    grass: ['grass', 'grass_names'], plant: ['plants', 'plant_names'], tree: ['trees', 'tree_names'],
    herbivore: ['herbivores', 'herbivore_names'], carnivore: ['carnivores', 'carnivore_names'],
  };
  const _BIO_SPECIES_MAX = 5;

  // ── pure helpers (from app-planet.js) ──
  const calcLevel = (a, t) => {
    a = Number(a || 0); t = Number(t || 0);
    if (a >= 49 && a <= 51 && t >= 49 && t <= 51) return 5;
    if (a >= 39 && a <= 59 && t >= 39 && t <= 59) return 4;
    if (a >= 29 && a <= 69 && t >= 29 && t <= 69) return 3;
    if (a >= 19 && a <= 79 && t >= 19 && t <= 79) return 2;
    if (a >= 9 && a <= 89 && t >= 9 && t <= 89) return 1;
    return 0;
  };
  const _LEVEL_RANGES = { 1: { level: 1, min: 9, max: 89 }, 2: { level: 2, min: 19, max: 79 }, 3: { level: 3, min: 29, max: 69 }, 4: { level: 4, min: 39, max: 59 }, 5: { level: 5, min: 49, max: 51 } };
  const rangeForLevel = (l) => _LEVEL_RANGES[Math.min(5, Math.max(1, l))];
  const targetLevelForPlanet = (p) => { const l = calcLevel(p.atmosphere, p.temperature); return Math.min(5, Math.max(1, l + (l < 5 ? 1 : 0))); };
  const distToRange = (v, r) => (v < r.min ? r.min - v : v > r.max ? v - r.max : 0);
  const climateDistance = (a, t, r) => distToRange(a, r) + distToRange(t, r);
  const centerRatio = (v) => 1 - Math.abs(Math.max(0, Math.min(100, Number(v || 0))) - 50) / 50;
  function climateColor(value) {
    const t = Math.max(0, Math.min(1, centerRatio(value)));
    const red = [224, 64, 64], yellow = [214, 182, 66], green = [48, 208, 96];
    const mix = (a, b, amt) => a.map((c, i) => Math.round(c + (b[i] - c) * amt));
    const rgb = t < 0.5 ? mix(red, yellow, t / 0.5) : mix(yellow, green, (t - 0.5) / 0.5);
    return `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
  }
  const bioCount = (p, attr) => Math.max(0, Math.min(_BIO_SPECIES_MAX, Number(p[attr] || 0)));
  function biosphereDiagnostics(p) {
    const level = calcLevel(p.atmosphere, p.temperature);
    const stability = Math.max(0, Number(p.stability || 0));
    const production = p.production_rate ?? 0;
    const missing = _BIO_CHAIN.find((s) => bioCount(p, s.attr) < 1);
    const weakest = _BIO_CHAIN.reduce((cur, s) => (!cur ? s : bioCount(p, s.attr) < bioCount(p, cur.attr) ? s : cur), null);
    let tone = 'good', bioType = null;
    if (level < 1) tone = 'danger';
    else if (missing) { tone = 'danger'; bioType = missing.type; }
    else if (stability < level && weakest) { tone = 'warn'; bioType = weakest.type; }
    return { level, stability, production, tone, bioType };
  }
  function terraformBlockReason(p) {
    if (!S.ship?.id) return 'No ship available';
    if (!shipAtPlanet(S.ship, p)) return 'Move ship into orbit to terraform';
    if (!S.ship.terraform_id && !S.ship.terraform) return 'Install a terraform module';
    if (p.is_capital && p.owner_id !== S.ship.owner_id) return 'Enemy capitals cannot be terraformed';
    return '';
  }
  function terraformPreview(p, attribute, increase) {
    const oldValue = Number(p[attribute] || 0);
    const newValue = Math.max(0, Math.min(100, oldValue + (increase ? 1 : -1)));
    const oldLevel = calcLevel(p.atmosphere, p.temperature);
    const newA = attribute === 'atmosphere' ? newValue : Number(p.atmosphere || 0);
    const newT = attribute === 'temperature' ? newValue : Number(p.temperature || 0);
    const newLevel = calcLevel(newA, newT);
    const target = rangeForLevel(oldLevel < 5 ? Math.max(1, oldLevel + 1) : 5);
    const oldD = climateDistance(p.atmosphere, p.temperature, target);
    const newD = climateDistance(newA, newT, target);
    const label = attribute === 'atmosphere' ? 'Atmosphere' : 'Temperature';
    const verb = increase ? 'Raise' : 'Lower';
    let tone = 'neutral';
    if (newValue === oldValue) tone = 'danger';
    else if (newLevel > oldLevel || newD < oldD) tone = 'good';
    else if (newLevel < oldLevel) tone = 'danger';
    else if (newD > oldD) tone = 'warn';
    const blocked = terraformBlockReason(p);
    return {
      sign: increase ? '+' : '-', attribute, increase,
      tone: blocked ? 'disabled' : tone, disabled: !!blocked,
      title: blocked ? blocked : `${verb} ${label}: ${f(oldValue)} → ${f(newValue)}. Cost: ${f(GAME.TERRAFORM_ENERGY_COST)} energy`,
    };
  }
  function bioPrereqReason(p, type) {
    if (type === 'herbivore') {
      const next = bioCount(p, 'herbivores') + 1;
      const missing = [Number(p.grass || 0) < next ? 'grass' : '', Number(p.plants || 0) < next ? 'plants' : '', Number(p.trees || 0) < next ? 'trees' : ''].filter(Boolean);
      if (missing.length) return `Needs ${missing.join('/')}`;
    } else if (type === 'carnivore') {
      if (bioCount(p, 'carnivores') + 1 > Number(p.herbivores || 0)) return 'Needs herbivores';
    }
    return '';
  }
  function bioActionState(p, step, diag) {
    const count = bioCount(p, step.attr);
    const speciesLabel = BIO_TYPE_LABELS[step.type] || step.label;
    const recommended = step.type === diag.bioType;
    let reason = '';
    if (!recommended) reason = 'Not current upgrade';
    else if (diag.level < 1) reason = 'Climate blocked';
    else if (count >= diag.level) reason = 'Limit reached';
    else reason = bioPrereqReason(p, step.type);
    if (recommended && !reason) {
      if (!S.ship?.id) reason = 'No ship';
      else if (!shipAtPlanet(S.ship, p)) reason = 'Ship away';
      else if (!S.ship.terraform_id && !S.ship.terraform) reason = 'Need terraformer';
      else if (Number(S.ship.energy || 0) < GAME.BIO_ENERGY_COST) reason = 'Need energy';
    }
    const disabled = !!reason;
    return { hidden: disabled || !recommended, disabled, recommended, label: `Add ${speciesLabel}`, title: `Add ${speciesLabel} for ${f(GAME.BIO_ENERGY_COST)} energy` };
  }
  const ballOutputName = (c) => { c = String(c || 'red').trim() || 'red'; return `${c.charAt(0).toUpperCase()}${c.slice(1)} Ball`; };
  const completionSteps = (p) => { const level = Math.max(0, Math.min(5, Number(p?.level || 0))); const stability = Math.max(0, Math.min(5, Number(p?.stability || 0))); return { level, stability, done: level + stability, total: 10 }; };
  const completionStyle = (p) => { const s = completionSteps(p); return `--planet-completion-angle:${Math.round((s.done / s.total) * 360)}deg;--planet-completion-steps:${s.done};`; };
  function summarizeDeposit(items = []) {
    const total = (items || []).reduce((s, i) => s + Number(i.quantity || 0), 0);
    return { total };
  }

  // ── component state ──
  let p = null;
  let loading = true;
  let error = '';
  let mode = 'none';        // 'none' | 'enemy' | 'planet'
  let isOwner = false;
  let isGameOwner = false;   // game owner/admin — may designate any planet a sanctuary
  let shipHere = false;
  let canAct = false;       // enemy view with ship in orbit
  let planetItems = [];     // owner deposit
  let claimShipItems = [];
  let claimName = '';
  let renaming = false;
  let renameValue = '';
  let depositOpen = false;
  let viewerSlot;
  let gateTick = 0;         // per-second tick to re-evaluate energy/presence gates

  // The deposit list can transfer into the ship only while it's in orbit and the hold state is known.
  // Recompute whenever the deposit refreshes (planetItems) or a tick/transfer fires (gateTick).
  const depositTransferTarget = () => (shipAtPlanet(S.ship, S.currentPlanet) && S.shipHoldTransferReady !== false && S.currentPlanet)
    ? S.currentPlanet.id : null;
  $: depositPlanetId = (planetItems, gateTick, depositTransferTarget());

  // Always an object (never null): the template reads diag.stability/diag.production, and during a reactive
  // flush the inner bindings can update with p transiently null before the {:else} block is torn down —
  // reading diag.* on null would throw and abort the render (leaving the planet view broken, globe unloaded).
  $: diag = biosphereDiagnostics(p || {});
  $: claimed = !!p?.owner_id;
  $: showBiology = mode === 'enemy' || isOwner || shipHere;
  $: showClaim = mode === 'planet' && shipHere && !p?.owner_id;
  $: depositSummary = summarizeDeposit(planetItems);
  $: depositCapacity = p?.ball_capacity ?? 0;
  $: depositPct = depositCapacity > 0 ? Math.min(100, Math.round((depositSummary.total / depositCapacity) * 100)) : 0;
  $: depositTone = depositPct > 90 ? 'blocking' : depositPct > 70 ? 'limiting' : 'ready';
  $: claimCost = GAME.CLAIM_RED_BALL_COST;
  $: claimHaveRed = ballQty(claimShipItems, 'red');
  // gate-dependent derivations reference gateTick + p + S.ship so they recompute on the 1s tick.
  // Never null (same reason as diag): the template iterates terraformRows[attr]; transient null would throw.
  $: terraformRows = (gateTick, p) ? { atmosphere: [terraformPreview(p, 'atmosphere', false), terraformPreview(p, 'atmosphere', true)], temperature: [terraformPreview(p, 'temperature', false), terraformPreview(p, 'temperature', true)] } : { atmosphere: [], temperature: [] };
  $: bioSteps = (gateTick, p && diag) ? _BIO_CHAIN.map((step) => {
    const count = bioCount(p, step.attr);
    const target = Math.max(1, diag.level);
    let tone = 'ready';
    if (diag.level < 1) tone = 'waiting';
    else if (count <= 0) tone = step.type === diag.bioType ? 'blocking' : 'waiting';
    else if (count === diag.stability && diag.stability < diag.level) tone = 'limiting';
    else if (count < target) tone = 'limiting';
    const fill = Math.max(0, Math.min(100, Math.round((Math.min(_BIO_SPECIES_MAX, count) / _BIO_SPECIES_MAX) * 100)));
    return { step, count: Math.max(0, Math.min(_BIO_SPECIES_MAX, count)), tone, recommended: step.type === diag.bioType, fill, action: bioActionState(p, step, diag) };
  }) : [];

  // ── live ball-production timer (patches the deposit modal ball row) ──
  let _ballTimer = null;
  function stopBallTimer() { if (_ballTimer) { clearInterval(_ballTimer); _ballTimer = null; } }
  function startBallTimer(pl, totalBalls) {
    stopBallTimer();
    if (!pl?.owner_id) return;
    const production = biosphereDiagnostics(pl).production;
    if (production <= 0) return;
    const capacity = pl.ball_capacity ?? 0;
    const native0 = totalBalls - (S.planetNonNativeBalls || 0);
    const t0 = Date.now();
    const ballColor = pl.ball_color || 'red';
    _ballTimer = setInterval(() => {
      const currentNative = projectPlanetNativeBalls(native0, production, t0, capacity, Date.now());
      // Bump the native ball stack in place so the deposit list (InventoryList) and summary tick up
      // live while the modal is open; the component recomputes its transfer max from the new quantity.
      let changed = false;
      planetItems = planetItems.map(it => {
        if (inventoryItemBallColor(it.name) === ballColor && Number(it.quantity || 0) !== currentNative) {
          changed = true;
          return { ...it, quantity: currentNative };
        }
        return it;
      });
      if (changed) {
        S.planetInventoryItems = planetItems;
        S.planetInventorySummary = { total: planetItems.reduce((s, i) => s + Number(i.quantity || 0), 0) };
      }
    }, 2000);
  }
  function seedBallTimer(pl, items) {
    const total = BALL_COLORS.reduce((s, c) => s + ballQty(items, c), 0);
    const native = ballQty(items, pl.ball_color || 'red');
    S.planetNonNativeBalls = total - native;
    startBallTimer(pl, total);
  }

  // ── load ──
  async function load() {
    const traveling = S.ship ? shipVisuallyTraveling(S.ship) : false;
    let pp = planet || S.currentPlanet;
    if (!pp && !traveling) pp = await getShipOrbitPlanet(S.ship);
    if (!pp) { mode = 'none'; loading = false; return; }
    S.currentPlanet = pp;
    shipHere = shipAtPlanet(S.ship, pp);
    isOwner = pp.owner_id === S.player?.id;
    isGameOwner = !!(S.player?.is_admin || S.player?.is_owner);
    if (!shipHere && !isOwner) { p = pp; mode = 'enemy'; canAct = false; loading = false; afterRender(); return; }
    try {
      const pd = await api('GET', `/planets/${pp.id}`);
      S.currentPlanet = pd;
      const pdIsOwner = pd.owner_id === S.player?.id;
      if (pdIsOwner) planetItems = await getPlanetInventory(pd.id);
      if (shipHere) {
        const sd = S.ship ? await api('GET', `/ships/${S.ship.id}`) : null;
        if (sd) S.ship = syncShipTravelAnimation(sd);
        if (pd.owner_id && !pdIsOwner) { p = pd; mode = 'enemy'; canAct = true; loading = false; afterRender(); return; }
        if (!pd.owner_id && S.ship?.id) claimShipItems = await getShipInventory(S.ship.id);
      }
    } catch (e) { error = errorMessage(e); loading = false; return; }
    p = S.currentPlanet;
    isOwner = p.owner_id === S.player?.id;
    shipHere = shipAtPlanet(S.ship, p);
    S.planetInventoryItems = planetItems;
    mode = 'planet';
    loading = false;
    afterRender();
  }

  async function afterRender() {
    await tick();
    if (viewerSlot && p) dive(viewerSlot, viewerParams(p));
    if (isOwner) seedBallTimer(p, planetItems);
    // After an inline deposit/ship transfer, refresh the deposit + ship + mission objective.
    S.onTransferComplete = async () => {
      if (!S.currentPlanet) return;
      const items = await refreshDeposit();
      seedBallTimer(S.currentPlanet, items);
      if (S.ship?.id) await loadShip();
      gateTick++;
    };
  }

  // ── deposit modal ──
  async function refreshShipHoldForTransfer() {
    if (!S.ship?.id) { S.shipHoldUsed = 0; S.shipHoldTransferReady = false; return; }
    try {
      const items = await getShipInventory(S.ship.id);
      S.shipHoldUsed = items.reduce((t, i) => t + Number(i.quantity || 0), 0);
      S.shipHoldTransferReady = true;
    } catch (e) { S.shipHoldTransferReady = false; }
  }
  async function refreshDeposit() {
    if (!S.currentPlanet?.id || S.currentPlanet.owner_id !== S.player?.id) { planetItems = []; return []; }
    const here = shipAtPlanet(S.ship, S.currentPlanet);
    const [items] = await Promise.all([getPlanetInventory(S.currentPlanet.id), here ? refreshShipHoldForTransfer() : Promise.resolve()]);
    planetItems = items;
    S.planetInventoryItems = items;
    return items;
  }
  let depositError = '';
  let depositLoading = false;
  async function openDeposit() {
    if (!S.currentPlanet?.id) return;
    depositOpen = true;
    depositError = '';
    depositLoading = true;
    try { await refreshDeposit(); }
    catch (e) { depositError = errorMessage(e, 'Unable to load deposit'); }
    finally { depositLoading = false; }
  }
  // Destroy handler passed to <InventoryList>; refreshes the deposit after a successful destroy.
  async function destroyDepositItem(instanceId, quantity) {
    if (!S.currentPlanet?.id) return;
    try { await api('POST', `/planets/${S.currentPlanet.id}/destroy-item`, { instance_id: instanceId, quantity }); await refreshDeposit(); }
    catch (e) { showTopAlert('err', errorMessage(e)); }
  }
  function closeDeposit() {
    depositOpen = false;
  }

  // ── sensory feedback (level/stability burst) — declarative: an {#if burst} block in #planet-command.
  let burst = null;       // { kind, label, key }
  let _burstTimer = null;
  function sensory(kind, amount = 1) {
    const labelText = kind === 'level' ? 'LEVEL UP' : amount > 1 ? `STABILITY +${f(amount)}` : 'STABILITY UP';
    burst = { kind, label: labelText, key: (burst?.key || 0) + 1 };
    clearTimeout(_burstTimer);
    _burstTimer = setTimeout(() => { burst = null; }, 1300);
    playUiSound(kind === 'level' ? 'mission' : 'confirm');
    if (navigator?.vibrate) navigator.vibrate(kind === 'level' ? [18, 34, 18] : [14, 22, 14]);
  }

  // ── actions ──
  async function doTerraform(attribute, increase) {
    try {
      const prevLevel = Number(p.level ?? calcLevel(p.atmosphere, p.temperature) ?? 0);
      await api('POST', `/planets/${p.id}/terraform`, { ship_id: S.ship.id, attribute, increase, steps: 1 });
      const fresh = await api('GET', `/planets/${p.id}`);
      Object.assign(p, fresh);
      if (S.currentPlanet) Object.assign(S.currentPlanet, fresh);
      if (S.ship?.id) await loadShip();
      p = p; gateTick++;
      // Capacity may have dropped → the server clamped the deposit; refresh items and re-anchor the ball
      // timer so the projection uses the new cap (otherwise it keeps growing toward the old capacity).
      if (isOwner) seedBallTimer(p, await refreshDeposit());
      const nextLevel = Number(fresh.level ?? calcLevel(fresh.atmosphere, fresh.temperature) ?? 0);
      if (nextLevel > prevLevel) sensory('level', nextLevel - prevLevel);
      updatePlanet({ atmosphere: fresh.atmosphere, temperature: fresh.temperature, grass: fresh.grass || 0, plants: fresh.plants || 0, trees: fresh.trees || 0 });
      updateDivePlanet(viewerParams(p));   // keep the in-map globe in sync (no reload)
    } catch (e) { showTopAlert('err', errorMessage(e)); }
  }
  async function doBuyBio(type) {
    if (!type) return;
    if (!S.ship?.id) { showTopAlert('err', 'No ship available'); return; }
    try {
      const oldStability = Number(p.stability ?? biosphereDiagnostics(p).stability ?? 0);
      const r = await api('POST', `/planets/${p.id}/buy-bio`, { ship_id: S.ship.id, bio_type: type });
      const [countAttr, namesAttr] = _BIO_ATTRS[type] || [];
      if (countAttr) {
        p[countAttr] = r.count;
        if (Number.isFinite(r.new_stability)) p.stability = r.new_stability;
        if (!p[namesAttr]) p[namesAttr] = [];
        p[namesAttr] = [...p[namesAttr], r.name];
        if (S.currentPlanet) { S.currentPlanet[countAttr] = r.count; if (Number.isFinite(r.new_stability)) S.currentPlanet.stability = r.new_stability; S.currentPlanet[namesAttr] = p[namesAttr]; }
      }
      p = p; gateTick++;
      const newStability = Number(p.stability ?? r.new_stability ?? biosphereDiagnostics(p).stability ?? 0);
      if (newStability > oldStability) sensory('stability', newStability - oldStability);
      updatePlanet({ atmosphere: p.atmosphere, temperature: p.temperature, grass: p.grass || 0, plants: p.plants || 0, trees: p.trees || 0 });
      updateDivePlanet(viewerParams(p));   // keep the in-map globe in sync (no reload)
      if (S.ship?.id) await loadShip();
    } catch (e) { showTopAlert('err', errorMessage(e)); }
  }
  async function doClaim() {
    const name = claimName.trim();
    if (!name || !S.ship) return;
    try {
      await api('POST', `/planets/${p.id}/claim`, { ship_id: S.ship.id, name });
      await refreshCurrentPlayer().catch(() => {});
      await loadShip();
      const fresh = await api('GET', `/planets/${p.id}`);
      S.currentPlanet = fresh;
      navigate('planet', { planet: fresh });
    } catch (e) { showTopAlert('err', errorMessage(e)); }
  }
  function doConquer() {
    if (!S.ship?.id) { showTopAlert('err', 'No ship available'); return; }
    openConquerPreviewModal(p, async () => {
      const r = await api('POST', `/planets/${p.id}/conquer`, { ship_id: S.ship.id });
      await loadShip();
      if (r?.success === false) { openConquerResultModal(r, p.name || 'planet'); }
      else {
        await refreshCurrentPlayer().catch(() => {});
        const fresh = await api('GET', `/planets/${p.id}`);
        S.currentPlanet = fresh;
        navigate('planet', { planet: fresh });
        openConquerResultModal(r, p.name || 'planet');
      }
    });
  }

  // ── rename ──
  const focusSelect = (node) => { node.focus(); node.select?.(); };
  function startRename() { renameValue = p.name; renaming = true; }
  async function saveRename() {
    const name = renameValue.trim();
    if (!name || name === p.name) { renaming = false; return; }
    try {
      await api('PUT', `/planets/${p.id}`, { name });
      p.name = name; p = p;
      if (S.currentPlanet) S.currentPlanet.node = { ...S.currentPlanet.node, name };
      renaming = false;
    } catch (e) { showTopAlert('err', errorMessage(e)); renaming = false; }
  }

  function openOwnerProfile() {
    navigate('player-profile', { player_id: p.owner_id, username: p.owner?.username || ownerName(p) });
  }

  // ── sanctuary (owner toggle + public chat) ──
  let sanctuaryBusy = false;
  async function doSetSanctuary(on) {
    if (!p?.id || sanctuaryBusy) return;
    sanctuaryBusy = true;
    try {
      const r = await api('POST', `/planets/${p.id}/sanctuary`, { on });
      p.is_sanctuary = r.is_sanctuary; p = p;
      if (S.currentPlanet) S.currentPlanet.is_sanctuary = r.is_sanctuary;
    } catch (e) { showTopAlert('err', errorMessage(e)); }
    finally { sanctuaryBusy = false; }
  }

  let chat = null;                 // { messages, loading, error }
  let chatText = '';
  let chatHistoryEl;
  const chatTime = (m) => new Date(m.created_at * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  function appendChatMsg(m) {
    if (!chat || !m || chat.messages.some((x) => x.id === m.id)) return;
    chat = { ...chat, messages: [...chat.messages, m] };
    tick().then(() => { if (chatHistoryEl) chatHistoryEl.scrollTop = chatHistoryEl.scrollHeight; });
  }
  async function openSanctuaryChat() {
    if (!S.ship) return;
    chat = { messages: [], loading: true, error: '' };
    chatText = '';
    try {
      const r = await api('GET', `/ships/${S.ship.id}/sanctuary-chat`);
      chat = { ...chat, messages: r.messages || [], loading: false };
      await tick(); if (chatHistoryEl) chatHistoryEl.scrollTop = chatHistoryEl.scrollHeight;
    } catch (e) { chat = { ...chat, loading: false, error: errorMessage(e) }; }
  }
  function closeSanctuaryChat() { chat = null; }
  async function sendSanctuaryChat() {
    const text = chatText.trim();
    if (!text || !S.ship) return;
    try {
      const m = await api('POST', `/ships/${S.ship.id}/sanctuary-chat`, { text });
      chatText = '';
      appendChatMsg(m);   // SSE echo is de-duped by id
    } catch (e) { showTopAlert('err', errorMessage(e)); }
  }
  const offSanctuaryChat = onSSEEvent('sanctuary_chat', (m) => {
    if (chat && m && m.node_id === S.ship?.current_node_id) appendChatMsg(m);
  });

  // ── lifecycle ──
  onMount(() => { load(); });

  const offPlanet = onSSEEvent('planet', (data) => {
    if (!p || p.id !== data.id) return;
    Object.assign(p, data);
    if (S.currentPlanet) Object.assign(S.currentPlanet, data);
    if (data.balls !== undefined) { startBallTimer(p, data.balls + (S.planetNonNativeBalls || 0)); p = p; return; }
    p = p; gateTick++;
    updatePlanet({ atmosphere: data.atmosphere, temperature: data.temperature, grass: data.grass || 0, plants: data.plants || 0, trees: data.trees || 0 });
    updateDivePlanet(viewerParams(p));   // keep the in-map globe in sync (no reload)
    refreshDeposit().then((items) => { if (isOwner) seedBallTimer(p, items); }).catch(() => {});
  });
  const offShip = onSSEEvent('ship', () => { if (p) gateTick++; });

  const _gateInterval = setInterval(() => { if (p) gateTick++; }, 1000);

  onDestroy(() => {
    stopBallTimer();
    clearTimeout(_burstTimer);
    clearInterval(_gateInterval);
    offPlanet && offPlanet();
    offShip && offShip();
    offSanctuaryChat && offSanctuaryChat();
    surface();
    if (S.onTransferComplete) S.onTransferComplete = null;
  });
</script>

{#if loading}
  <div class="section text-muted">LOADING PLANET…</div>
{:else if error}
  <div class="section"><Alert type="err" msg={error} /></div>
{:else if mode === 'none' || !p}
  <div class="section text-muted">NO PLANET SELECTED</div>
{:else}
  <div class="section" id="planet-command">
    {#if burst}
      {#key burst.key}
        <div class="planet-sensory-burst planet-sensory-burst-{burst.kind}"><span>{burst.label}</span></div>
      {/key}
    {/if}
    <div style="display:flex;justify-content:center;padding:8px 0 14px">
      <div class="planet-viewer" bind:this={viewerSlot} style={completionStyle(p)} role="img"
        aria-label="Planet completion {completionSteps(p).done} of {completionSteps(p).total} steps"
        title="Planet completion: {completionSteps(p).done}/{completionSteps(p).total} steps"></div>
    </div>
    <div class="row">
      <span class="entity-name planet-title-inline">
        <span class="planet-title-name">
          {#if renaming}
            <span class="rename-inline-editor">
              <input class="rename-input" type="text" maxlength="32" bind:value={renameValue} use:focusSelect
                on:keydown={(e) => { if (e.key === 'Enter') saveRename(); else if (e.key === 'Escape') renaming = false; }}>
              <button class="btn btn-primary btn-icon rename-control rename-ok" on:click={saveRename}><Icon name="ok" /></button>
              <button class="btn btn-ghost btn-icon rename-control rename-cancel" on:click={() => (renaming = false)}><Icon name="close" /></button>
            </span>
          {:else}
            <span id="planet-name-label">{p.name}</span>
            {#if isOwner}<button class="btn btn-ghost btn-icon icon-button" title="Rename" on:click={startRename}><Icon name="edit" /></button>{/if}
          {/if}
        </span>
      </span>
      <span class="chip chip-accent" id="planet-level-chip">Level {f(p.level)}</span>
    </div>
    {#if p.is_capital || p.is_sanctuary || p.owner?.novice_protected}
      <div class="planet-badges-row">
        {#if p.is_capital}<CapitalBadge />{/if}
        {#if p.is_sanctuary}<SanctuaryBadge />{/if}
        {#if p.owner?.novice_protected}<span class="chip chip-accent planet-novice-inline" title="Owner under novice protection — cannot be conquered"><Icon name="shield" /> Novice</span>{/if}
      </div>
    {/if}

    {#if p.owner_id}
      <div class="row">
        <span class="label">Owner</span>
        <span class="value" style="display:flex;align-items:center;gap:8px">
          <button class="btn btn-ghost owner-profile-btn planet-owner-name-link {isOwner ? 'text-self' : ''}" on:click={openOwnerProfile}>{ownerName(p) || 'Unknown'}</button>
        </span>
      </div>
    {:else}
      <Row label="Owner"><Icon name="planet" cls="icon-muted" /> Unclaimed</Row>
    {/if}

    <div class="row"><span class="label">Stability</span><span class="value" id="planet-stability-val">{f(diag.stability)}/5</span></div>
    <div class="row"><span class="label">Ball</span><span class="value planet-header-ball-value" id="planet-output-val">
      <span class="bio-output-item"><span>{ballOutputName(p.ball_color)}</span><BallSwatch color={p.ball_color} cls="bio-output-ball" /></span>
    </span></div>
    {#if claimed}
      <div class="row"><span class="label">Production</span><span class="value" id="planet-production-val">{f(diag.production)} {diag.production === 1 ? 'ball' : 'balls'}/second</span></div>
    {/if}

    {#if isOwner}
      <div class="planet-owner-stockpile">
        <button type="button" class="vitals-step vitals-hold-card planet-hold-card is-{depositTone}" id="planet-hold-card" aria-haspopup="dialog" aria-label="Manage deposit" on:click={openDeposit}>
          <div class="hold-card-shell"><div class="hold-card-main">
            <div class="bio-health-top"><span><Icon name="unload" /> Deposit</span></div>
            <div class="bio-health-count{depositSummary.total > depositCapacity ? ' hold-over' : ''}">{f(depositSummary.total)} / {f(depositCapacity)} units</div>
            <div class="bio-health-meter"><span style="width:{depositPct}%"></span></div>
          </div></div>
        </button>
      </div>
    {/if}
  </div>

  {#if p.is_sanctuary && shipHere}
    <div class="section">
      <button class="btn btn-ghost btn-full" type="button" on:click={openSanctuaryChat}><Icon name="msg" /> Sanctuary chat</button>
    </div>
  {/if}

  {#if showClaim}
    <div class="section">
      <div class="card-title secondary-title">CLAIM</div>
      <div class="form-group" style="margin-bottom:8px">
        <label for="claim-name">Planet name</label>
        <input type="text" id="claim-name" maxlength="32" bind:value={claimName}>
      </div>
      <button class="btn btn-primary btn-full" id="claim-btn" on:click={doClaim}>
        Claim
        {#if claimHaveRed >= claimCost}
          <span class="action-cost">({f(claimCost)} <BallSwatch color="red" cls="cost-ball" />)</span>
        {:else}
          <span class="action-cost cost-load">(LOAD {f(claimCost - claimHaveRed)} <BallSwatch color="red" cls="cost-ball" />)</span>
        {/if}
      </button>
    </div>
  {/if}

  {#if mode === 'enemy' && canAct}
    <div class="section">
      <div class="card-title secondary-title">CONQUER</div>
      <div class="text-muted" style="margin-bottom:8px">{p.is_capital ? 'Enemy capitals cannot be conquered' : ''}</div>
      <button class="btn btn-danger btn-full" id="conquer-btn" type="button" disabled={p.is_capital} on:click={doConquer}><Icon name="attack" /> Conquer</button>
      <div><StanceButton /></div>
    </div>
  {/if}

  {#if showBiology}
    <div class="section" id="planet-biosphere-section">
      <div class="card-title secondary-title">BIOLOGY</div>
      <div id="biosphere-panel" class="planet-biosphere-block">
        <div id="biosphere-health" class="biosphere-health">
          <div class="bio-health-steps biosphere-card-grid">
            <!-- climate: atmosphere + temperature -->
            {#each ['atmosphere', 'temperature'] as attr}
              {@const value = Math.max(0, Math.min(100, Number(p[attr] || 0)))}
              <div class="bio-health-step bio-climate-step is-ready">
                <div class="bio-health-top"><span>{attr === 'atmosphere' ? 'Atmosphere' : 'Temperature'}</span></div>
                <div class="bio-climate-control">
                  <div class="bio-climate-control-head"><strong id={attr === 'atmosphere' ? 'planet-atmo-val' : 'planet-temp-val'}>{value}/100</strong></div>
                  <div class="bio-health-meter climate-value-meter"><span style="width:{value}%;background:{climateColor(value)}"></span></div>
                  <div class="terraform-preview-row" data-terraform-row={attr}>
                    {#each terraformRows[attr] as tp}
                      <button class="btn btn-ghost btn-sm terraform-btn terraform-preview-btn terraform-preview-{tp.tone}"
                        title={tp.title} aria-label={tp.title} disabled={tp.disabled}
                        on:click={() => doTerraform(tp.attribute, tp.increase)}>
                        <span class="terraform-btn-sign">{tp.sign}</span>
                        <span class="terraform-btn-energy">({f(GAME.TERRAFORM_ENERGY_COST)} <Icon name="battery" />)</span>
                      </button>
                    {/each}
                  </div>
                </div>
              </div>
            {/each}
            <!-- biosphere chain -->
            {#each bioSteps as bs (bs.step.type)}
              <div class="bio-health-step is-{bs.tone}{bs.recommended ? ' is-recommended' : ''}">
                <div class="bio-health-top"><span>
                  <span class="planet-stat-label"><Icon name={bs.step.icon} cls="planet-stat-icon" /><span class="planet-stat-label-text">{bs.step.label}</span></span>
                </span></div>
                <div class="bio-health-count">{bs.count}/{_BIO_SPECIES_MAX}</div>
                <div class="bio-health-meter"><span style="width:{bs.fill}%"></span></div>
                {#if !bs.action.hidden}
                  <button type="button" class="btn btn-ghost btn-sm bio-add-btn{bs.action.recommended ? ' is-recommended' : ''}"
                    title={bs.action.title} aria-label={bs.action.title} disabled={bs.action.disabled}
                    on:click={() => doBuyBio(bs.step.type)}>
                    <span>{bs.action.label}</span>
                    <strong>({f(GAME.BIO_ENERGY_COST)} <Icon name="battery" />)</strong>
                  </button>
                {/if}
              </div>
            {/each}
          </div>
        </div>
      </div>
    </div>
  {/if}

  {#if isGameOwner}
    <div class="section">
      <div class="card-title secondary-title">OWNER CONTROLS</div>
      <button type="button" class="sanctuary-toggle" class:on={p.is_sanctuary} disabled={sanctuaryBusy}
        aria-pressed={p.is_sanctuary} on:click={() => doSetSanctuary(!p.is_sanctuary)}
        title="A sanctuary blocks attacks and conquest here and opens a public chat for ships present">
        <span class="sanctuary-toggle-text"><Icon name="shield" /> Sanctuary</span>
        <span class="sanctuary-switch" aria-hidden="true"><span class="sanctuary-knob"></span></span>
      </button>
    </div>
  {/if}

  <!-- deposit modal -->
  {#if depositOpen}
    <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
    <div class="rts-modal hold-modal open" on:click={(e) => { if (e.currentTarget === e.target) closeDeposit(); }}>
      <div class="rts-modal-box" role="dialog" aria-modal="true">
        <div class="rts-modal-header">
          <div class="rts-modal-title"><span class="rts-modal-title-text">DEPOSIT</span></div>
          <button type="button" class="btn btn-ghost btn-icon rts-modal-close planet-hold-close-control" aria-label="Close" on:click={closeDeposit}><Icon name="close" /></button>
        </div>
        <div class="rts-modal-body planet-hold-modal-body">
          {#if depositLoading}
            <div class="text-muted">Loading deposit...</div>
          {:else if depositError}
            <div class="alert alert-err">{depositError}</div>
          {:else}
            <InventoryList items={planetItems} source="planet" planetId={depositPlanetId} handlers={{ destroy: destroyDepositItem }} />
          {/if}
        </div>
        <div class="rts-modal-compose">
          <div class="rts-modal-status" aria-live="polite">{f(depositSummary.total)} units</div>
        </div>
      </div>
    </div>
  {/if}

  <!-- sanctuary public chat -->
  {#if chat}
    <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
    <div class="rts-modal message-modal open" on:click={(e) => { if (e.currentTarget === e.target) closeSanctuaryChat(); }}>
      <div class="rts-modal-box" role="dialog" aria-modal="true">
        <div class="rts-modal-header">
          <div class="rts-modal-title"><span class="rts-modal-title-text">SANCTUARY: <span>{p.name}</span></span></div>
          <button type="button" class="btn btn-ghost btn-icon rts-modal-close" aria-label="Close" on:click={closeSanctuaryChat}><Icon name="close" /></button>
        </div>
        <div class="rts-modal-body" bind:this={chatHistoryEl}>
          {#if chat.loading}<div class="empty-muted">LOADING...</div>
          {:else if chat.error}<div class="empty-muted">{chat.error}</div>
          {:else if !chat.messages.length}<div class="empty-muted">NO MESSAGES</div>
          {:else}
            {#each chat.messages as m (m.id)}
              {@const mine = m.sender_id === S.player?.id}
              <div class="dm-msg" class:dm-mine={mine}>
                <div class="dm-msg-meta">{mine ? 'YOU' : m.sender_username} · {chatTime(m)}</div>
                <div class="dm-msg-text">{m.text}</div>
              </div>
            {/each}
          {/if}
        </div>
        <div class="rts-modal-compose">
          <input type="text" maxlength="500" placeholder="Message..." autocomplete="off"
            bind:value={chatText} on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); sendSanctuaryChat(); } }}>
          <button class="btn btn-primary" type="button" on:click={sendSanctuaryChat}>SEND</button>
        </div>
      </div>
    </div>
  {/if}
{/if}
