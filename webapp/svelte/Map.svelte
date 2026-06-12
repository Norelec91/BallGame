<script>
  // Galaxy map screen — the declarative Svelte port of app-map.js. All the DOM (selection panel,
  // sensors, DM, overlays) is reactive markup; the only imperative part is the three.js scene + its rAF
  // loop (the exempted "three.js part"), kept in onMount/onDestroy. The per-frame overlay positions are
  // computed from scene.projectWorld() and written to reactive vars, so even those render via style/class
  // bindings (no .style/.classList writes). Map logic (data load, moveShipTo, pick math) is reused from
  // lib/map-logic.js. Being a bundled component, it imports the engine directly — no __ENGINE bridge.
  import { onMount, onDestroy, tick } from 'svelte';
  import {
    S, RT, api, eta, ownerLabel, ownerName, navigate, loadShip, shipAtNode, shipEtaSecs,
    shipVisuallyTraveling, shipVisuallyArrived, travelAnimComplete, serverNowEpoch, playerColor,
    withBtn, showTopAlert, errorMessage, refreshShipHop, onSSEEvent, getDetectedShips, fmtNumber,
    onboardingIsComplete,
  } from './lib/app-core.js';
  import {
    _map, reloadMapData, refreshVisibleShips, moveShipTo, mapPickRadii, planetForNode,
    mapOnboardingNodeId, mapOnboardingPlanet, blocksOnboardingReturnToCapital,
    GAIA_COLOR, MAP_SHIP_CLUSTER_MIN, MAP_VISIBLE_SHIPS_INTERVAL_MS, GALAXY_RELOAD_DEBOUNCE_MS,
  } from './lib/map-logic.js';
  import { clickOutside } from './actions/clickOutside.js';
  import Icon from './ui/Icon.svelte';
  import BallSwatch from './ui/BallSwatch.svelte';
  import Row from './ui/Row.svelte';
  import Alert from './ui/Alert.svelte';

  const cssVar = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

  // ── reactive UI state ──
  let canvasEl, screenEl, panelEl;
  let scene = null, raf = null;
  let loadError = '';
  let selected = null;                 // planet | { __shipKind, ship, node_id } | node
  let sensorOpen = false;
  let sensors = [];                    // [{ ship }]
  let sensorTargetId = null;
  let dm = null;                       // { recipientId, name, messages, loading, error }
  let dmText = '';
  let dmHistoryEl;
  let etaText = '';
  let marker = { hidden: true, x: 0, y: 0, label: '', focus: false };
  let moveBtnFocus = false;
  let recenter = { hidden: true, bottom: 12 };
  let panelDy = 0, panelSwiping = false;

  // ── selection ──
  function setSelected(item) {
    selected = item || null;
    _map.selected = selected;
    _map.dirty = true;
    if (!item || item.__shipKind) { _map.path = []; return; }
    const nodeId = item.node_id !== undefined ? item.node_id : item.id;
    _map.path = [];
    _map.pathRequestFor = nodeId;
    if (S.ship?.current_node_id && nodeId !== S.ship.current_node_id) {
      api('GET', `/ships/${S.ship.id}/path/${nodeId}`)
        .then((r) => { if (_map.pathRequestFor === nodeId) { _map.path = r.path || []; _map.dirty = true; } })
        .catch(() => {});
    }
  }
  const selectShip = (ship, kind) => ship ? setSelected({ __shipKind: kind, ship, node_id: ship.current_node_id ?? null }) : setSelected(null);

  // ── action list for the selection panel (mirrors updateMapInfo/renderShipContext) ──
  $: identifiedContact = selected?.__shipKind && selected.__shipKind !== 'own'
    && selected.ship?.tier === 'intel' && selected.ship?.owner_id != null;
  $: contactOwnerName = identifiedContact
    ? (((S.mapDetectedShips || []).find((e) => String(e.ship?.owner_id) === String(selected.ship.owner_id))?.ship) ? ownerLabel((S.mapDetectedShips || []).find((e) => String(e.ship?.owner_id) === String(selected.ship.owner_id)).ship) : null)
    : null;

  function actionsFor(item) {
    if (!item) return [];
    const a = [];
    const addMove = (nodeId) => {
      const here = shipAtNode(S.ship, nodeId);
      const dest = S.ship && !shipVisuallyArrived(S.ship) && S.ship.destination_node_id === nodeId;
      if (S.ship && !here && !dest) {
        const blocked = blocksOnboardingReturnToCapital(item);
        a.push({ cls: 'btn-primary', icon: 'ship', label: 'Move Here', move: true,
          disabled: blocked, title: blocked ? 'Finish the guided route before returning home.' : null,
          fn: (e) => moveShipTo(item, e.currentTarget) });
      }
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
      if (isOwner) {
        a.push({ cls: 'btn-ghost', icon: 'planet', label: 'Manage planet', fn: () => { S.currentPlanet = planet; navigate('planet', { planet }); } });
        addMove(nodeId);
      } else {
        a.push({ cls: 'btn-ghost', icon: 'planet', label: 'Planet detail', fn: () => { S.currentPlanet = planet; navigate('planet', { planet }); } });
        if (shipAtNode(S.ship, nodeId)) {
          const occupied = !!planet.owner_id;
          a.push({ cls: 'btn-primary', icon: occupied ? 'attack' : 'flag', label: occupied ? 'Conquer planet' : 'Claim planet', fn: () => { S.currentPlanet = planet; navigate('planet', { planet }); } });
        } else addMove(nodeId);
      }
    } else addMove(nodeId);
    return a;
  }
  $: actions = actionsFor(selected);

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
  function recenterOnShip() {
    const n = S.ship && _map.nodeCoords[S.ship.current_node_id];
    if (n && scene) scene.setView(n.x, n.y, 8);
    else showTopAlert('info', 'No ship to center on.');
  }
  function panelTouchStart(e) { if (!selected) return; panelDy = 0; panelSwiping = true; panelEl._sy = e.touches[0].clientY; }
  function panelTouchMove(e) { if (!panelSwiping) return; panelDy = Math.max(0, e.touches[0].clientY - (panelEl._sy || 0)); }
  function panelTouchEnd() { if (!panelSwiping) return; panelSwiping = false; if (panelDy > 60) setSelected(null); panelDy = 0; }

  // ── three.js scene pick/dive ──
  function handlePick(sx, sy) {
    if (!scene) return;
    const r = mapPickRadii();
    let ship = null, sd = r.shipPick ** 2;
    for (const h of scene.getShipHits()) { const d = (h.x - sx) ** 2 + (h.y - sy) ** 2; if (d < sd) { sd = d; ship = h; } }
    let node = null, nd = r.planetPick ** 2;
    for (const ni of scene.nodeIndex) { if (!ni) continue; const p = scene.projectWorld(ni.x, ni.y); const d = (p.x - sx) ** 2 + (p.y - sy) ** 2; if (d < nd) { nd = d; node = ni; } }
    let cluster = null, cd = r.clusterPick ** 2;
    for (const c of scene.getClusterHits()) { const d = (c.x - sx) ** 2 + (c.y - sy) ** 2; if (d < cd) { cd = d; cluster = c; } }
    if (cluster && !node && !ship) setSelected(planetForNode(cluster.node_id));
    else if (ship && (!node || sd <= nd)) selectShip(ship.ship, ship.kind);
    else if (node) setSelected(node.ref);
    else setSelected(null);
    scene.redraw();
  }
  let _dived = false;
  function handleDive(planet, progress) {
    if (planet && progress >= 0.999 && !_dived) { _dived = true; navigate('planet', { planet }); }
    else if (progress < 0.5) _dived = false;
  }

  // ── per-frame overlay updates (computed from the 3D camera; written to reactive vars) ──
  function updateEta() {
    if (!shipVisuallyTraveling(S.ship)) { if (etaText) etaText = ''; return; }
    const t = S.ship.paused_epoch_seconds ? 'Stranded' : eta(Math.max(0, shipEtaSecs(S.ship)));
    if (t !== etaText) etaText = t;
  }
  function updateRecenter() {
    const hidden = !onboardingIsComplete();
    const bottom = panelEl ? panelEl.offsetHeight + 12 : 12;
    if (recenter.hidden !== hidden || recenter.bottom !== bottom) recenter = { hidden, bottom };
  }
  function updateMarker() {
    const targetNodeId = mapOnboardingNodeId();
    const planet = mapOnboardingPlanet();
    const nodeId = planet?.node_id ? Number(planet.node_id) : null;
    const selNode = _map.selected ? Number(_map.selected.node_id ?? _map.selected.id) : null;
    const traveling = nodeId && Number(S.ship?.destination_node_id) === nodeId && shipVisuallyTraveling(S.ship);
    const c = nodeId ? _map.nodeCoords[nodeId] : null;
    const eligible = !!(planet && scene && c && selNode !== nodeId && !traveling);
    const showMove = !!(targetNodeId && planet && !eligible && selNode === nodeId);
    const markerFocus = !!(targetNodeId && planet && eligible);
    let next = { hidden: true, x: 0, y: 0, label: '', focus: false };
    if (eligible) { const p = scene.projectWorld(c.x, c.y); next = { hidden: false, x: p.x, y: p.y, label: `Select ${planet.name}`, focus: markerFocus }; }
    if (next.hidden !== marker.hidden || next.x !== marker.x || next.y !== marker.y || next.focus !== marker.focus || next.label !== marker.label) marker = next;
    if (moveBtnFocus !== showMove) moveBtnFocus = showMove;
    // Global onboarding focus-mode flag (the body class the dim/lock CSS keys off); only the map owns it
    // on a targeted map beat — non-map beats are left to svelte/actions/onboarding.js.
    if (targetNodeId) {
      const on = markerFocus || showMove;
      document.body.classList.toggle('onboarding-focus-active', on);
      if (on) document.body.dataset.onboardingFocus = 'map'; else delete document.body.dataset.onboardingFocus;
    }
  }

  // ── lifecycle ──
  let offHandlers = [];
  let reloadTimer = null;
  const onResize = () => { if (scene && canvasEl) scene.resize(); };
  function scheduleReload() {
    if (S.route !== 'map' || reloadTimer) return;
    reloadTimer = setTimeout(() => { reloadTimer = null; if (S.route === 'map') reloadMapData().catch(() => {}); }, GALAXY_RELOAD_DEBOUNCE_MS);
  }

  onMount(async () => {
    try { await Promise.all([reloadMapData(), loadShip()]); }
    catch (e) { loadError = errorMessage(e, 'Unable to load map.'); return; }
    _map.selected = null;
    selected = null;
    await tick();
    const { createGalaxyScene } = await import('../galaxy-scene.js');
    if (!canvasEl) return;
    scene = createGalaxyScene({
      inputEl: canvasEl,
      getRect: () => screenEl.getBoundingClientRect(),
      starColor: cssVar('--text-muted'),
      getState: () => ({
        planets: S.planets, otherNodes: S.otherNodes, edges: S.edges,
        nodeCoords: _map.nodeCoords, bounds: _map.bounds, ownerMap: _map.nodeOwnerMap,
        selected: _map.selected, path: _map.path, ship: S.ship, visibleShips: S.mapVisibleShips,
      }),
      playerColor, gaiaColor: GAIA_COLOR, now: serverNowEpoch,
      ownColor: () => (S.player ? playerColor(S.player.id) : cssVar('--accent')),
      routeColor: () => (S.player ? playerColor(S.player.id) : cssVar('--accent')),
      clusterMin: MAP_SHIP_CLUSTER_MIN, palette: { accent: cssVar('--accent') },
      onPick: handlePick, onDive: handleDive,
    });
    scene.redraw();
    const onboardingPlanet = mapOnboardingPlanet();
    const saved = (!onboardingPlanet && onboardingIsComplete()) ? S.mapCamera3 : null;
    if (saved) scene.setCamera(saved);
    else { scene.fit(); const shipNode = S.ship && _map.nodeCoords[S.ship.current_node_id]; if (shipNode) scene.setView(shipNode.x, shipNode.y, 8); }
    scene.setInteractive(onboardingIsComplete());
    window.addEventListener('resize', onResize);
    offHandlers = [
      onSSEEvent('planet', (data) => { if (data.node_id !== undefined) { _map.nodeOwnerMap[data.node_id] = data.owner_id ?? null; _map.dirty = true; } }),
      onSSEEvent('galaxy_updated', scheduleReload),
      onSSEEvent('foreign_ship', () => { if (!shipVisuallyTraveling(S.ship)) refreshSensors().catch(() => {}); }),
      onSSEEvent('chat', (msg) => { if (dm && msg.sender_id === dm.recipientId) { dm = { ...dm, messages: [...dm.messages, msg] }; tick().then(() => { if (dmHistoryEl) dmHistoryEl.scrollTop = dmHistoryEl.scrollHeight; }); } }),
    ];

    // render loop (the three.js part)
    let last = performance.now(), lastPathRef = _map.path;
    const frame = () => {
      if (!scene || !canvasEl) { raf = null; return; }
      const now = performance.now(); const dt = (now - last) / 1000; last = now;
      if (_map.dirty) { _map.dirty = false; scene.redraw(); }
      if (_map.path !== lastPathRef) { lastPathRef = _map.path; scene.redraw(); }
      scene.setInteractive(onboardingIsComplete());
      scene.frame(dt);
      updateEta(); updateRecenter(); updateMarker();
      if (Date.now() - (_map.visibleShipsFetchedAt || 0) >= MAP_VISIBLE_SHIPS_INTERVAL_MS) refreshVisibleShips();
      if (S.ship && S.ship.arrival_epoch_seconds > 0 && !S.ship.paused_epoch_seconds &&
          (travelAnimComplete(S.ship) || serverNowEpoch() >= S.ship.arrival_epoch_seconds) && !_map.shipArrivalRefreshing) {
        _map.shipArrivalRefreshing = true; const prev = S.ship;
        refreshShipHop(prev).finally(() => { _map.shipArrivalRefreshing = false; });
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
  });

  onDestroy(() => {
    if (raf) cancelAnimationFrame(raf);
    if (reloadTimer) clearTimeout(reloadTimer);
    if (onboardingIsComplete() && scene) S.mapCamera3 = scene.getCamera();
    if (scene) { try { scene.destroy(); } catch (_) { /* gone */ } scene = null; }
    offHandlers.forEach((o) => o && o());
    window.removeEventListener('resize', onResize);
    document.body.classList.remove('onboarding-focus-active');
    delete document.body.dataset.onboardingFocus;
  });
</script>

{#if loadError}
  <div class="section"><Alert type="err" msg={loadError} /></div>
{:else}
  <div id="map-screen" bind:this={screenEl}>
    <div id="map-canvas" bind:this={canvasEl}></div>

    <button id="map-onboarding-target" class="map-onboarding-target" class:onboarding-focus-target={marker.focus}
      type="button" hidden={marker.hidden} style="left:{marker.x}px;top:{marker.y}px"
      aria-label={marker.label} title={marker.label}
      on:click|preventDefault|stopPropagation={() => mapOnboardingPlanet() && setSelected(mapOnboardingPlanet())}></button>

    {#if etaText}
      <div id="map-eta-overlay" class="map-eta-overlay">
        <div class="map-eta-kicker"><Icon name="ship" /> ETA</div>
        <div class="map-eta-value">{etaText}</div>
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
      use:clickOutside={() => (sensorOpen = false)}>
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

    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div id="map-panel" class:is-empty={!selected} bind:this={panelEl} style="transform:translateY({panelDy}px)">
      <div id="map-panel-handle" on:touchstart|passive={panelTouchStart} on:touchmove|passive={panelTouchMove} on:touchend={panelTouchEnd} on:touchcancel={panelTouchEnd}></div>
      <div id="map-context" class="section">
        <div id="map-info">
          {#if selected}
            {#if selected.__shipKind === 'own'}
              <div class="row"><span class="entity-name"><Icon name="ship" /> {selected.ship.name || 'Your ship'}</span><span class="chip chip-accent">Your ship</span></div>
              <Row label="Status">{shipVisuallyTraveling(S.ship) ? `In transit · ${eta(Math.max(0, shipEtaSecs(S.ship)))}` : 'Docked'}</Row>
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
                  <span class="planet-title-name"><Icon name="planet" /> {selected.name || 'Unclaimed planet'}</span>
                  {#if selected.is_capital}<span class="chip chip-warn planet-capital-inline"><Icon name="capital" /> Capital</span>{/if}
                </span>
                <span class="chip chip-accent">Level {fmtNumber(selected.level)}</span>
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
            <button class="btn {a.cls} btn-full map-context-btn" class:onboarding-focus-target={a.move && moveBtnFocus}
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
    <div id="dm-modal" class="rts-modal message-modal open" on:click={(e) => { if (e.target === e.currentTarget) closeDm(); }}>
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
            bind:value={dmText} on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); sendDm(e); } }}>
          <button class="btn btn-primary" id="dm-send" type="button" on:click={sendDm}>SEND</button>
        </div>
      </div>
    </div>
  {/if}
{/if}
