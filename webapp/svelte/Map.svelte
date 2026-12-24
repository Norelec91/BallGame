<script>
  // Galaxy map screen — the declarative Svelte port of app-map.js. All the DOM (selection panel,
  // sensors, DM, ETA/recenter chrome) is reactive markup; the galaxy itself — nodes, ships, route,
  // labels and the selection ring — is all drawn in the persistent three.js
  // engine behind this HUD. The per-frame hooks here only drive a few reactive HUD vars (ETA text,
  // recenter button). Map logic (data load, moveShipTo, pick math) is reused
  // from lib/map-logic.js. Being a bundled component, it imports the engine directly — no __ENGINE bridge.
  import { onMount, onDestroy, tick } from 'svelte';
  import {
    S, RT, api, eta, ownerLabel, ownerName, navigate, loadShip, shipAtNode, shipEtaSecs,
    shipVisuallyTraveling, shipVisuallyArrived, travelAnimComplete, serverNowEpoch, playerColor,
    withBtn, showTopAlert, errorMessage, refreshShipHop, onSSEEvent, getDetectedShips, fmtNumber,
  } from '../lib/app-core.js';
  import {
    _map, refreshVisibleShips, moveShipTo, mapPickRadii, planetForNode, loadWaypoints, jumpShipTo,
    GAIA_COLOR, MAP_SHIP_CLUSTER_MIN, MAP_VISIBLE_SHIPS_INTERVAL_MS,
  } from '../lib/map-logic.js';
  // Phase A: the galaxy scene + render loop + pan/zoom now live in the persistent game engine; this
  // component is the map HUD — it reads the live selection from S.worldSelection and plugs its per-frame
  // overlay updates (eta/recenter/marker) into the engine loop via onFrame.
  import {
    ensureEngine, selectWorld, onFrame, setView as engineSetView,
    setDiveHandler, hasScene, setHudInset, centerWorld,
    selectPickerTarget, closeMapPicker,
  } from '../lib/game-engine.js';
  import { sStore } from './store.js';
  import { clickOutside } from './actions/clickOutside.js';
  import Icon from './ui/Icon.svelte';
  import BallSwatch from './ui/BallSwatch.svelte';
  import Row from './ui/Row.svelte';
  import Alert from './ui/Alert.svelte';
  import CapitalBadge from './ui/CapitalBadge.svelte';
  import SanctuaryBadge from './ui/SanctuaryBadge.svelte';

  const cssVar = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

  // ── reactive UI state ──
  let panelEl;
  let loadError = '';
  const worldSelection = sStore('worldSelection');
  const shipStore = sStore('ship');
  // Overlapping-hit picker (game-engine sets S.mapPicker = { x, y, targets } on an ambiguous tap).
  const mapPicker = sStore('mapPicker');
  // Move the picker node to <body> so its position:fixed/z-index escapes #map-screen's stacking context
  // (#map-screen has z-index:1, which would otherwise trap it below the header/tab bar).
  function portal(node) {
    document.body.appendChild(node);
    return { destroy() { node.remove(); } };
  }
  // The picker sizes to its content; clamp using its measured size (fallbacks until first render) so it
  // stays on-screen wherever it's tapped.
  let pickerW = 0, pickerH = 0;
  $: pickerPos = $mapPicker ? {
    left: Math.max(8, Math.min($mapPicker.x + 10, window.innerWidth - 8 - (pickerW || 360))),
    top: Math.max(8, Math.min($mapPicker.y + 10, window.innerHeight - 8 - (pickerH || 240))),
  } : null;
  const playerStore = sStore('player');
  $: selected = $worldSelection;       // planet | { __shipKind, ship, node_id } | node (engine-owned)

  // On selecting a planet/node, centre it in the visible area ABOVE the panel — but at the CURRENT zoom
  // (just a pan, no dramatic zoom-out/in). Runs after the panel has grown so the HUD inset is current.
  let _lastFramedSel = null;
  $: frameSelection(selected);
  function frameSelection(sel) {
    if (!hasScene() || !sel || sel.__shipKind) { _lastFramedSel = null; return; }
    const nodeId = sel.node_id ?? sel.id;
    if (nodeId === _lastFramedSel) return;
    _lastFramedSel = nodeId;
    const c = _map.nodeCoords[nodeId];
    if (!c) return;
    // Use the panel's CONTENT height (scrollHeight) for the inset: it's the final height immediately,
    // unaffected by the max-height open transition — so we centre right away, no wait. Clamp to the
    // panel's max coverage (~0.4 vh) in case content is very tall.
    tick().then(() => {
      if (sel !== selected) return;   // selection changed during the microtask
      setHudInset(panelEl ? Math.min(panelEl.scrollHeight, window.innerHeight * 0.4) : 0);
      centerWorld(c.x, c.y, true);
    });
  }
  let sensorOpen = false;
  let sensors = [];                    // [{ ship }]
  let sensorTargetId = null;
  let dm = null;                       // { recipientId, name, messages, loading, error }
  let dmText = '';
  let dmHistoryEl;
  let etaText = '';
  let recenter = { hidden: true, bottom: 12 };
  let chatBtn = { hidden: true, bottom: 12 };   // floating "Chat" button (shown at a sanctuary)
  let chat = null;                              // planet chat: { name, messages, loading, error }
  let chatText = '';
  let chatHistoryEl;
  // While a chat is open, switch the viewport so the on-screen keyboard RESIZES the layout (pushing the
  // chat up) instead of overlaying it; restore the app default (overlays-content) otherwise. The app uses
  // overlays-content elsewhere so the world doesn't reflow on input focus — so this is scoped to chats.
  function setChatKeyboardResize(on) {
    const m = document.querySelector('meta[name="viewport"]');
    if (m) m.setAttribute('content',
      'width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=' + (on ? 'resizes-content' : 'overlays-content'));
  }
  $: setChatKeyboardResize(!!(dm || chat));
  // Keep the open chat pinned to the latest message: when the keyboard opens the layout shrinks
  // (resizes-content) and the message list's scrollTop stays put, so the bottom (recent) messages slide
  // out of view. Re-scroll to the bottom on the visual-viewport resize and on input focus.
  function scrollChatToBottom() {
    const el = dm ? dmHistoryEl : (chat ? chatHistoryEl : null);
    if (el) el.scrollTop = el.scrollHeight;
  }
  function onChatViewportResize() { if (dm || chat) requestAnimationFrame(scrollChatToBottom); }
  let panelDy = 0, panelSwiping = false;

  // ── selection ── (the path-fetch + scene redraw live in the engine's selectWorld now)

  // ── action list for the selection panel (mirrors updateMapInfo/renderShipContext) ──
  $: identifiedContact = selected?.__shipKind && selected.__shipKind !== 'own'
    && selected.ship?.tier === 'intel' && selected.ship?.owner_id != null;
  $: contactOwnerName = identifiedContact
    ? ((sensors.find((e) => String(e.ship?.owner_id) === String(selected.ship.owner_id))?.ship) ? ownerLabel(sensors.find((e) => String(e.ship?.owner_id) === String(selected.ship.owner_id)).ship) : null)
    : null;   // read the reactive local `sensors` (not S.mapDetectedShips) so it tracks the sensor poll

  // The player's waypoints (saved ones + the virtual defaults; the engine rings them on the map), by node
  // id: a waypoint node offers "Jump Here" instead of "Mark Waypoint".
  const waypointsStore = sStore('waypoints');
  $: waypointNames = new Map(($waypointsStore || []).map((w) => [Number(w.node_id), w.node_name]));
  async function markWaypoint(btn) {
    if (!S.ship?.id) return;
    await withBtn(btn, async () => {
      try {
        await api('POST', `/ships/${S.ship.id}/save-waypoint`);
        showTopAlert('info', 'Waypoint saved.');
        await loadWaypoints().catch(() => {});   // ring the node now that it's saved
      } catch (e) { showTopAlert('err', errorMessage(e)); }
    });
  }
  // Server clock in whole seconds, advanced from the frame hook: drives the jump cooldown countdown.
  let nowSec = serverNowEpoch();
  $: jumpCooldownLeft = Math.max(0, Number($shipStore?.jump_cooldown_until || 0) - nowSec);
  async function jumpHere(nodeId, name, btn) {
    // A jump cannot be undone, so a stray tap must not move the ship.
    if (!window.confirm(`Jump to ${name || 'this waypoint'}? The jump is instant.`)) return;
    await withBtn(btn, async () => {
      try { await jumpShipTo(nodeId); }   // the jump watch below recenters on the ship once it lands
      catch (e) { showTopAlert('err', errorMessage(e)); }
    });
  }

  function actionsFor(item) {
    if (!item) return [];
    const a = [];
    const addMove = (nodeId) => {
      const here = shipAtNode(S.ship, nodeId);
      const dest = S.ship && !shipVisuallyArrived(S.ship) && S.ship.destination_node_id === nodeId;
      if (S.ship && !here && !dest) {
        a.push({ cls: 'btn-primary', icon: 'ship', label: 'Move Here', move: true,
          fn: (e) => moveShipTo(item, e.currentTarget) });
      }
    };
    // A waypoint the ship isn't at: jump there. Disabled, as the server would refuse it, while the ship
    // travels, charges a jump or is on jump cooldown (the label counts the cooldown down).
    const addJump = (nodeId) => {
      if (!S.ship || !waypointNames.has(Number(nodeId)) || shipAtNode(S.ship, nodeId)) return;
      const charging = Number(S.ship.jump_ready_epoch_seconds || 0) > 0;
      const traveling = Number(S.ship.arrival_epoch_seconds || 0) > 0;
      const label = charging ? 'Jumping…' : jumpCooldownLeft > 0 ? `Jump in ${eta(jumpCooldownLeft)}` : 'Jump Here';
      a.push({ cls: 'btn-primary', icon: 'ship', label,
        disabled: charging || traveling || jumpCooldownLeft > 0,
        title: traveling ? 'The ship must be docked to jump' : undefined,
        fn: (e) => jumpHere(nodeId, waypointNames.get(Number(nodeId)) || item.name, e.currentTarget) });
    };
    if (item.__shipKind) {
      const { __shipKind: kind, ship } = item;
      if (kind === 'own') return [{ cls: 'btn-ghost', icon: 'ship', label: 'Ship detail', fn: () => navigate('ship') }];
      if (!identifiedContact) return [];
      const shipName = ship.name || 'Unknown ship';
      return [
        { cls: 'btn-ghost', icon: 'ship', label: 'Ship detail', fn: () => navigate('ship', { inspect: { shipId: ship.id, myShipId: S.ship?.id, ownerName: contactOwnerName, shipName, returnTo: 'map' } }) },
        { cls: 'btn-ghost', icon: 'msg', label: 'Message', fn: () => openDm(ship.owner_id, shipName) },
        { cls: 'btn-ghost', icon: 'edit', label: 'Player profile', fn: () => navigate('player-profile', { player_id: ship.owner_id, username: contactOwnerName || undefined, returnTo: 'map' }) },
      ];
    }
    const isPlanet = item.node_id !== undefined;
    const nodeId = isPlanet ? item.node_id : item.id;
    if (isPlanet) {
      const planet = item;
      const isOwner = planet.owner_id === S.player?.id;
      a.push({ cls: 'btn-ghost', icon: 'planet', label: isOwner ? 'Manage planet' : 'Planet detail', fn: () => { S.currentPlanet = planet; navigate('planet', { planet }); } });
      // Where you're orbiting (docked at this node) and not yet saved: mark it as a jump waypoint.
      if (shipAtNode(S.ship, nodeId) && !shipVisuallyTraveling(S.ship) && !waypointNames.has(Number(nodeId))) {
        a.push({ cls: 'btn-ghost', icon: 'pin', label: 'Mark Waypoint', fn: (e) => markWaypoint(e.currentTarget) });
      }
      if (isOwner) {
        addMove(nodeId);
      } else if (shipAtNode(S.ship, nodeId)) {
        const occupied = !!planet.owner_id;
        a.push({ cls: 'btn-primary', icon: occupied ? 'attack' : 'flag', label: occupied ? 'Conquer planet' : 'Claim planet', fn: () => { S.currentPlanet = planet; navigate('planet', { planet }); } });
      } else addMove(nodeId);
    } else addMove(nodeId);
    addJump(nodeId);
    return a;
  }
  // $shipStore/$playerStore are dependencies because actionsFor() gates Move/Conquer/Claim/Waypoint/Jump on
  // the ship's position and the player's ownership — so the menu refreshes when the ship arrives/leaves or
  // ownership changes, not only when the selection, the waypoint set or the jump cooldown changes.
  $: actions = ($shipStore, $playerStore, waypointNames, jumpCooldownLeft, actionsFor(selected));

  // ── sensors ──
  async function refreshSensors() {
    if (!S.ship) { sensors = []; sensorTargetId = null; S.mapDetectedShips = []; S.mapSensorTargetId = null; return; }
    if (shipVisuallyTraveling(S.ship)) { sensors = []; sensorTargetId = null; S.mapDetectedShips = []; S.mapSensorTargetId = null; return; }
    const ships = await getDetectedShips(S.ship.id);
    S.mapDetectedShips = ships;
    sensors = ships;
    if (sensorTargetId && !ships.some(({ ship }) => String(ship.id) === String(sensorTargetId))) sensorTargetId = null;
    S.mapSensorTargetId = sensorTargetId;
  }
  function toggleSensors() {
    sensorOpen = !sensorOpen;
    if (sensorOpen) refreshSensors().catch((e) => showTopAlert('err', errorMessage(e)));
  }
  // Keep the sensor contacts (and the count badge) live without re-toggling: poll on the same cadence the
  // map uses for its drawn ships, plus the foreign_ship SSE below.
  let _sensorsFetchedAt = 0, _sensorsBusy = false;
  function tickSensors() {
    if (_sensorsBusy || Date.now() - _sensorsFetchedAt < MAP_VISIBLE_SHIPS_INTERVAL_MS) return;
    _sensorsBusy = true; _sensorsFetchedAt = Date.now();
    refreshSensors().catch(() => {}).finally(() => { _sensorsBusy = false; });
  }
  function selectContact(ship) { sensorTargetId = String(ship.id); S.mapSensorTargetId = sensorTargetId; }
  const hullText = (s) => (s.hull > 0 ? `${fmtNumber(s.hp || 0)}/${fmtNumber(s.hull)}` : (s.hp ? fmtNumber(s.hp) : '?'));
  const hullPct = (s) => (s.hull > 0 ? Math.max(0, Math.min(100, Math.round(((s.hp || 0) / s.hull) * 100))) : 0);
  const hullState = (s) => ((s.hp || 0) <= 1 ? 'DISABLED' : hullPct(s) < 35 ? 'DAMAGED' : 'ACTIVE');
  function sensorDetail(s) { sensorOpen = false; navigate('ship', { inspect: { shipId: s.ship.id, myShipId: S.ship?.id, ownerName: ownerLabel(s.ship) || null, shipName: s.ship.name || 'Unknown ship', returnTo: 'map' } }); }
  function sensorProfile(s) { if (!s.ship.owner_id) { showTopAlert('err', 'No owner profile available.'); return; } sensorOpen = false; navigate('player-profile', { player_id: s.ship.owner_id, username: ownerLabel(s.ship) || 'Unknown' }); }

  // ── DM ──
  async function openDm(recipientId, recipientName) {
    S.dmRecipientId = recipientId;
    dm = { recipientId, name: recipientName, messages: [], loading: true, error: '' };
    dmText = '';
    try {
      const r = await api('GET', `/ships/${S.ship.id}/dm/${recipientId}`);
      dm = { ...dm, messages: r.messages || [], loading: false };
      await tick(); if (dmHistoryEl) dmHistoryEl.scrollTop = dmHistoryEl.scrollHeight;
    } catch (e) { dm = { ...dm, loading: false, error: errorMessage(e) }; }
  }
  function closeDm() { dm = null; S.dmRecipientId = null; }
  async function sendDm(e) {
    const text = dmText.trim();
    if (!text || !S.dmRecipientId || !S.ship) return;
    await withBtn(e?.currentTarget, async () => {
      await api('POST', `/ships/${S.ship.id}/dm/${S.dmRecipientId}`, { text });
      dmText = '';
      const r = await api('GET', `/ships/${S.ship.id}/dm/${S.dmRecipientId}`);
      dm = { ...dm, messages: r.messages || [] };
      await tick(); if (dmHistoryEl) dmHistoryEl.scrollTop = dmHistoryEl.scrollHeight;
    });
  }
  const dmTime = (m) => new Date(m.created_at * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  // ── recenter / swipe ──
  // The ship's live world position: its interpolated point along the current hop while traveling (so the
  // crosshair centers the SHIP, not the node it left), else the node it sits on. Mirrors galaxy-scene.
  function shipWorldPos() {
    const ship = S.ship;
    const cur = ship && _map.nodeCoords[ship.current_node_id];
    if (!cur) return null;
    const next = (ship.arrival_epoch_seconds > 0 && ship.next_hop_node_id != null) ? _map.nodeCoords[ship.next_hop_node_id] : null;
    if (!next) return { x: cur.x, y: cur.y };
    const dep = ship.departure_epoch_seconds, arr = ship.arrival_epoch_seconds;
    const now = ship.paused_epoch_seconds || serverNowEpoch();
    const frac = arr > dep ? Math.max(0, Math.min(1, (now - dep) / (arr - dep))) : 1;
    return { x: cur.x + (next.x - cur.x) * frac, y: cur.y + (next.y - cur.y) * frac };
  }
  function recenterOnShip() {
    const n = shipWorldPos();
    if (n && hasScene()) { setHudInset(panelEl ? panelEl.offsetHeight : 0); engineSetView(n.x, n.y, 300, true); }
    else showTopAlert('info', 'No ship to center on.');
  }
  // Tap the ETA badge → centre the map on the ship's destination. Mirrors recenterOnShip, including the
  // alert on failure. Use dest_x/dest_y (the SAME source that makes the ETA visible) with the
  // destination_node_id → nodeCoords lookup only as a fallback.
  function centerOnDestination() {
    const s = S.ship;
    let x = s && s.dest_x, y = s && s.dest_y;
    if ((x == null || y == null) && s && s.destination_node_id != null) {
      const n = _map.nodeCoords[s.destination_node_id];
      if (n) { x = n.x; y = n.y; }
    }
    if (x != null && y != null && hasScene()) { setHudInset(panelEl ? panelEl.offsetHeight : 0); centerWorld(x, y, true); }
    else showTopAlert('info', 'No destination to center on.');
  }
  // Jump watch: the server finalizes a charged jump only on a ship read or the background tick, and the
  // map never reads the ship — so once the charge time passes, force a read (loadShip triggers the
  // server-side finalize), then recenter on the ship once it lands at the new node.
  let _jumpPending = false, _jumpFinalizing = false;
  function tickJumpWatch() {
    const ready = Number(S.ship?.jump_ready_epoch_seconds || 0);
    if (RT.recenterOnShip && !(ready > 0)) {   // an instant jump landed before the map opened
      RT.recenterOnShip = false;
      recenterOnShip();
    }
    if (ready > 0) {
      _jumpPending = true;
      if (serverNowEpoch() >= ready && !_jumpFinalizing) {
        _jumpFinalizing = true;
        loadShip().finally(() => { _jumpFinalizing = false; });
      }
    } else if (_jumpPending) {
      _jumpPending = false;
      recenterOnShip();   // landed (or cancelled) → centre on the ship's current node
    }
  }
  function panelTouchStart(e) { if (!selected) return; panelDy = 0; panelSwiping = true; panelEl._sy = e.touches[0].clientY; }
  function panelTouchMove(e) { if (!panelSwiping) return; panelDy = Math.max(0, e.touches[0].clientY - (panelEl._sy || 0)); }
  function panelTouchEnd() { if (!panelSwiping) return; panelSwiping = false; if (panelDy > 60) selectWorld(null); panelDy = 0; }

  // Zooming into a planet shows the in-map 3D globe (galaxy-scene.updateDiveGlobe) but does NOT open the
  // planet screen — that's reached from the selection-panel buttons ("Manage planet" / "Planet detail").

  // ── per-frame overlay updates (computed from the 3D camera; written to reactive vars) ──
  function updateEta() {
    if (!shipVisuallyTraveling(S.ship)) { if (etaText) etaText = ''; return; }
    const t = S.ship.paused_epoch_seconds ? 'Stranded' : eta(Math.max(0, shipEtaSecs(S.ship)));
    if (t !== etaText) etaText = t;
  }
  function updateNow() {
    const n = serverNowEpoch();
    if (n !== nowSec) nowSec = n;
  }
  function updateRecenter() {
    const bottom = panelEl ? panelEl.offsetHeight + 12 : 12;
    if (recenter.hidden !== false || recenter.bottom !== bottom) recenter = { hidden: false, bottom };
  }

  // ── planet (public) chat — shown only when the ship is docked at a sanctuary ──
  function updateChatBtn() {
    const ship = S.ship;
    const here = !!(ship && !shipVisuallyTraveling(ship) && ship.current_node_id != null);
    const planet = here ? planetForNode(ship.current_node_id) : null;
    const hidden = !(planet && planet.is_sanctuary);
    const bottom = panelEl ? panelEl.offsetHeight + 12 : 12;
    if (chatBtn.hidden !== hidden || chatBtn.bottom !== bottom) chatBtn = { hidden, bottom };
  }
  const chatTime = (m) => new Date(m.created_at * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  function appendChatMsg(m) {
    if (!chat || !m || chat.messages.some((x) => x.id === m.id)) return;
    chat = { ...chat, messages: [...chat.messages, m] };
    tick().then(() => { if (chatHistoryEl) chatHistoryEl.scrollTop = chatHistoryEl.scrollHeight; });
  }
  async function openPlanetChat() {
    if (!S.ship) return;
    chat = { name: planetForNode(S.ship.current_node_id)?.name || 'Planet', messages: [], loading: true, error: '' };
    chatText = '';
    try {
      const r = await api('GET', `/ships/${S.ship.id}/planet-chat`);
      chat = { ...chat, messages: r.messages || [], loading: false };
      await tick(); if (chatHistoryEl) chatHistoryEl.scrollTop = chatHistoryEl.scrollHeight;
    } catch (e) { chat = { ...chat, loading: false, error: errorMessage(e) }; }
  }
  function closePlanetChat() { chat = null; }
  async function sendPlanetChat() {
    const text = chatText.trim();
    if (!text || !S.ship) return;
    try {
      const m = await api('POST', `/ships/${S.ship.id}/planet-chat`, { text });
      chatText = '';
      appendChatMsg(m);   // SSE echo is de-duped by id
    } catch (e) { showTopAlert('err', errorMessage(e)); }
  }

  // ── lifecycle ──
  let offHandlers = [];
  let offFrame = null;

  let mapAlive = false;

  onMount(async () => {
    // The persistent engine owns the scene + render loop + pan/zoom; ensure it exists (created once,
    // kept alive across navigation), then plug the HUD's per-frame overlay updates into the engine loop
    // and wire the map's SSE reactions. No scene creation / rAF here anymore.
    mapAlive = true;
    window.visualViewport?.addEventListener('resize', onChatViewportResize);
    try { await ensureEngine(); }
    catch (e) { loadError = errorMessage(e, 'Unable to load map.'); return; }
    if (!mapAlive) return;   // unmounted during the async ensureEngine — don't enable the world layer post-destroy
    document.body.classList.add('world-interactive');   // enable galaxy pan/zoom/tap while the map HUD is up
    selectWorld(null);
    loadWaypoints().catch(() => {});   // keep the last list on a transient failure
    offFrame = onFrame(() => { updateEta(); updateRecenter(); updateChatBtn(); tickJumpWatch(); tickSensors(); updateNow(); });
    offHandlers = [
      // Map live-state (ownership/sanctuary/appearance) is kept fresh by the persistent engine
      // (game-engine._wireMapStateSync), so it survives navigating off the map — no SSE map-state wiring
      // or catch-up resync here anymore. The HUD only mirrors a sanctuary toggle into the live selection
      // panel for the planet that's currently selected.
      onSSEEvent('planet', (data) => {
        if (data.node_id === undefined || data.is_sanctuary === undefined) return;
        if (S.worldSelection && S.worldSelection.node_id === data.node_id) S.worldSelection.is_sanctuary = !!data.is_sanctuary;
      }),
      onSSEEvent('foreign_ship', () => { if (!shipVisuallyTraveling(S.ship)) refreshSensors().catch(() => {}); }),
      onSSEEvent('chat', (msg) => { if (dm && msg.sender_id === dm.recipientId) { dm = { ...dm, messages: [...dm.messages, msg] }; tick().then(() => { if (dmHistoryEl) dmHistoryEl.scrollTop = dmHistoryEl.scrollHeight; }); } }),
      onSSEEvent('planet_chat', (m) => { if (chat && m && m.node_id === S.ship?.current_node_id) appendChatMsg(m); }),
    ];
  });

  onDestroy(() => {
    // Unplug the HUD; the engine + scene persist (no destroy here — that's the point of the engine).
    mapAlive = false;
    offFrame?.();
    window.visualViewport?.removeEventListener('resize', onChatViewportResize);
    setDiveHandler(null);
    offHandlers.forEach((o) => o && o());
    document.body.classList.remove('world-interactive');
    setChatKeyboardResize(false);   // restore the app default if we unmount with a chat open
  });
</script>

{#if loadError}
  <div class="section"><Alert type="err" msg={loadError} /></div>
{:else}
  <!-- Map HUD: the galaxy itself renders on the persistent engine's world layer behind this. #map-screen
       is a pointer-events:none overlay; its HUD children re-enable pointer-events (style.css). -->
  <div id="map-screen">
    {#if etaText}
      <div class="map-eta-tools">
        <button id="map-eta-overlay" class="map-eta-overlay" type="button"
          title="Center on destination" aria-label="Center map on destination"
          on:click={centerOnDestination}>
          <div class="map-eta-kicker"><Icon name="ship" /> ETA</div>
          <div class="map-eta-value">{etaText}</div>
        </button>
      </div>
    {/if}

    <div class="map-tools">
      <button id="map-sensor-toggle" class="map-sensor-toggle" type="button" aria-expanded={sensorOpen} on:click={toggleSensors}>
        <span class="map-sensor-label"><Icon name="sensor" /> SENSOR</span>
        <span id="map-sensor-count" class="map-sensor-count">{fmtNumber(sensors.length)}</span>
      </button>
    </div>

    <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
    <div id="map-sensor-panel" class="map-sensor-panel section" class:is-hidden={!sensorOpen}
      use:clickOutside={{ handler: () => (sensorOpen = false), ignore: '#map-sensor-toggle' }}>
      <div class="card-title secondary-title">SENSORS</div>
      <div id="map-sensor-list" class="map-sensor-list">
        {#if !sensors.length}
          <div class="empty-muted">NO CONTACTS</div>
        {:else}
          {#each sensors as c (c.ship.id)}
            {@const sel = String(sensorTargetId || '') === String(c.ship.id)}
            <div class="map-target-row" class:is-selected={sel} role="button" tabindex="0"
              on:click={(e) => { if (!e.target.closest('button')) selectContact(c.ship); }}
              on:keydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectContact(c.ship); } }}>
              <div class="map-target-head">
                <div class="map-target-id">
                  <span class="map-target-name">{c.ship.name}</span>
                  <span class="map-target-owner">{ownerLabel(c.ship) || '?'}</span>
                </div>
                <div class="map-target-hull">HULL {hullText(c.ship)}</div>
              </div>
              {#if sel}
                <div class="map-target-card">
                  <div class="map-target-status"><span>{hullState(c.ship)}</span></div>
                  <div class="map-target-meter"><span style="width:{hullPct(c.ship)}%"></span></div>
                  <div class="map-target-actions">
                    <button class="btn sensor-detail-btn" type="button" on:click|stopPropagation={() => sensorDetail(c)}><Icon name="ship" /> DETAIL</button>
                    <button class="btn sensor-msg-btn" type="button" on:click|stopPropagation={() => openDm(c.ship.owner_id, c.ship.name || 'UNKNOWN')}><Icon name="msg" /> MESSAGE</button>
                    <button class="btn sensor-profile-detail-btn" type="button" on:click|stopPropagation={() => sensorProfile(c)}><Icon name="edit" /> PROFILE</button>
                  </div>
                </div>
              {/if}
            </div>
          {/each}
        {/if}
      </div>
    </div>

    <button id="map-recenter-btn" class="map-recenter-btn" type="button" hidden={recenter.hidden}
      style="bottom:{recenter.bottom}px" title="Center on ship" aria-label="Center map on your ship" on:click={recenterOnShip}>
      <Icon name="crosshair" />
    </button>

    <button id="map-chat-btn" class="map-chat-btn" type="button" hidden={chatBtn.hidden}
      style="bottom:{chatBtn.bottom}px" title="Planet chat" aria-label="Open planet chat" on:click={openPlanetChat}>
      <Icon name="msg" /> Chat
    </button>

    {#if $mapPicker && pickerPos}
      <!-- Overlapping-hit picker: choose which target the tap meant (planets/nodes/ships at one spot). -->
      <div class="map-selection-picker" role="menu" style="left:{pickerPos.left}px;top:{pickerPos.top}px"
        bind:clientWidth={pickerW} bind:clientHeight={pickerH}
        use:portal use:clickOutside={closeMapPicker}>
        <div class="map-selection-picker-title">SELECT TARGET</div>
        <div class="map-selection-picker-list">
          {#each $mapPicker.targets as t (t.key)}
            <button class="map-selection-picker-row" type="button" role="menuitem" on:click={() => selectPickerTarget(t)}>
              <span class="map-selection-picker-name"><Icon name={t.icon} /> {t.label}</span>
              <span class="map-selection-picker-meta">{t.meta}</span>
            </button>
          {/each}
        </div>
      </div>
    {/if}

    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div id="map-panel" class:is-empty={!selected} bind:this={panelEl} style="transform:translateY({panelDy}px)">
      <div id="map-panel-handle" on:touchstart|passive={panelTouchStart} on:touchmove|passive={panelTouchMove} on:touchend={panelTouchEnd} on:touchcancel={panelTouchEnd}></div>
      <div id="map-context" class="section">
        <div id="map-info">
          {#if selected}
            {#if selected.__shipKind === 'own'}
              <div class="row"><span class="entity-name"><Icon name="ship" /> {selected.ship.name || 'Your ship'}</span><span class="chip chip-accent">Your ship</span></div>
              <Row label="Status">{shipVisuallyTraveling($shipStore) ? `In transit · ${eta(Math.max(0, shipEtaSecs($shipStore)))}` : 'Docked'}</Row>
            {:else if selected.__shipKind}
              {#if !identifiedContact}
                <div class="row"><span class="entity-name"><Icon name="ship" /> Unidentified contact</span><span class="chip">contact</span></div>
                <Row label="Intel">Out of identification range</Row>
              {:else}
                <div class="row"><span class="entity-name"><Icon name="ship" /> {selected.ship.name || 'Unknown ship'}</span><span class="chip chip-accent">Contact</span></div>
                {#if contactOwnerName}<Row label="Owner">{contactOwnerName}</Row>{/if}
              {/if}
            {:else if selected.node_id !== undefined}
              <div class="row">
                <span class="entity-name planet-title-inline">
                  <span class="planet-title-name">{selected.name || 'Unclaimed planet'}</span>
                </span>
              </div>
              <div class="planet-badges-row">
                <span class="chip chip-accent">Level {fmtNumber(selected.level)}</span>
                {#if selected.is_capital}<CapitalBadge />{/if}
                {#if selected.is_sanctuary}<SanctuaryBadge />{/if}
              </div>
              <Row label="Owner">
                {#if selected.owner_id}
                  <button class="btn btn-ghost owner-profile-btn planet-owner-name-link" class:text-self={selected.owner_id === S.player?.id}
                    on:click={() => navigate('player-profile', { player_id: selected.owner_id, username: selected.owner?.username || ownerName(selected), returnTo: 'map' })}>{ownerName(selected) || 'Unknown'}</button>
                {:else}<Icon name="planet" cls="icon-muted" /> Unclaimed{/if}
              </Row>
              {#if selected.ball_color}<Row label="Produces"><BallSwatch color={selected.ball_color} /></Row>{/if}
            {:else}
              <div class="row"><span class="label"><Icon name="space" /> {selected.name}</span><span class="chip">{selected.type}</span></div>
            {/if}
          {/if}
        </div>
        <div id="map-actions">
          {#each actions as a}
            <button class="btn {a.cls} btn-full map-context-btn"
              disabled={a.disabled} title={a.title} aria-disabled={a.disabled ? 'true' : undefined} on:click={a.fn}>
              <Icon name={a.icon} /> {a.label}
            </button>
          {/each}
        </div>
      </div>
    </div>
  </div>

  {#if dm}
    <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
    <div class="chat-screen open" on:click={(e) => { if (e.target === e.currentTarget) closeDm(); }}>
      <div id="dm-box" class="rts-modal-box">
        <div class="rts-modal-header">
          <div id="dm-title" class="rts-modal-title"><span class="rts-modal-title-text">MESSAGE: <span id="dm-recipient-name">{dm.name}</span></span></div>
          <button class="btn btn-ghost btn-icon rts-modal-close" type="button" aria-label="Close" on:click={closeDm}><Icon name="close" /></button>
        </div>
        <div id="dm-history" class="rts-modal-body" bind:this={dmHistoryEl}>
          {#if dm.loading}<div class="empty-muted">LOADING...</div>
          {:else if dm.error}<div class="empty-muted">{dm.error}</div>
          {:else if !dm.messages.length}<div class="empty-muted">NO MESSAGES</div>
          {:else}
            {#each dm.messages as m}
              {@const mine = m.sender_id === S.player?.id}
              <div class="dm-msg" class:dm-mine={mine}>
                <div class="dm-msg-meta">{mine ? 'YOU' : m.sender_username} · {dmTime(m)}</div>
                <div class="dm-msg-text">{m.text}</div>
              </div>
            {/each}
          {/if}
        </div>
        <div id="dm-compose" class="rts-modal-compose">
          <input type="text" id="dm-input" maxlength="500" placeholder="Message..." autocomplete="off"
            bind:value={dmText} on:focus={() => setTimeout(scrollChatToBottom, 300)} on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); sendDm(e); } }}>
          <button class="btn btn-primary" id="dm-send" type="button" on:click={sendDm}>SEND</button>
        </div>
      </div>
    </div>
  {/if}

  {#if chat}
    <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
    <div class="chat-screen open" on:click={(e) => { if (e.target === e.currentTarget) closePlanetChat(); }}>
      <div class="rts-modal-box" role="dialog" aria-modal="true">
        <div class="rts-modal-header">
          <div class="rts-modal-title"><span class="rts-modal-title-text">PLANET: <span>{chat.name}</span></span></div>
          <button class="btn btn-ghost btn-icon rts-modal-close" type="button" aria-label="Close" on:click={closePlanetChat}><Icon name="close" /></button>
        </div>
        <div class="rts-modal-body" bind:this={chatHistoryEl}>
          {#if chat.loading}<div class="empty-muted">LOADING...</div>
          {:else if chat.error}<div class="empty-muted">{chat.error}</div>
          {:else if !chat.messages.length}<div class="empty-muted">NO MESSAGES</div>
          {:else}
            {#each chat.messages as m (m.id)}
              {@const mine = m.sender_id === S.player?.id}
              <div class="dm-msg" class:dm-mine={mine} class:dm-external={m.is_external}>
                <div class="dm-msg-meta">{mine ? 'YOU' : String(m.sender_username || '').replace(/^@/, '')}{m.is_external ? ' (Telegram)' : ''} · {chatTime(m)}</div>
                <div class="dm-msg-text">{m.text}</div>
              </div>
            {/each}
          {/if}
        </div>
        <div class="rts-modal-compose">
          <input type="text" maxlength="500" placeholder="Message..." autocomplete="off"
            bind:value={chatText} on:focus={() => setTimeout(scrollChatToBottom, 300)} on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); sendPlanetChat(); } }}>
          <button class="btn btn-primary" type="button" on:click={sendPlanetChat}>SEND</button>
        </div>
      </div>
    </div>
  {/if}
{/if}
