<script>
  // Forge screen (module crafting) — ported from app-forge.js. Reuses GAME + helpers from app-core
  // (external) and Svelte reactivity in place of the manual updatePreview DOM updates.
  import { onMount } from 'svelte';
  import {
    S, api, loadShip, getShipInventory, showTopAlert, withBtn, errorMessage,
    SHIP_SLOT_OPTIONS, ballQty, GAME, fmtNumber,
  } from '../lib/app-core.js';
  import Icon from './ui/Icon.svelte';
  import BallSwatch from './ui/BallSwatch.svelte';

  const SLOT_META = {
    generator: { icon: 'generator', hint: 'Energy output' },
    battery: { icon: 'battery', hint: 'Energy storage' },
    engine: { icon: 'engine', hint: 'Travel speed' },
    terraform: { icon: 'tool', hint: 'Planet work' },
    weapon: { icon: 'weapon', hint: 'Attack power' },
    shields: { icon: 'shield', hint: 'Defense power' },
    sensors: { icon: 'sensor', hint: 'Map range' },
    cloaking: { icon: 'cloak', hint: 'Stealth' },
  };
  const COLORS = ['red', 'yellow', 'green'];        // orange/blue disabled (backend rejects them)
  const LABELS = { red: 'Red', yellow: 'Yellow', green: 'Green' };
  const TITLES = { red: 'Base power', yellow: 'Efficiency', green: 'Amplifier' };
  const RATE_KEY = { red: 'CRAFT_RED_PER_BONUS', yellow: 'CRAFT_YELLOW_PER_BONUS', green: 'CRAFT_GREEN_PER_BONUS' };

  const f = fmtNumber;
  const ballRate = (c) => GAME[RATE_KEY[c]];
  const colorCost = (c, bonus) => (bonus <= 0 ? 0 : Math.round(ballRate(c) * Math.pow(GAME.CRAFT_RED_FACTOR, bonus - 1)));
  const colorBonus = (c, balls) => { let b = 0; while (b < GAME.MAX_MODULE_BONUS && balls >= colorCost(c, b + 1)) b++; return b; };
  const redCost = (lvl) => colorCost('red', lvl);
  const sliderMax = (c, avail) => {
    const hardCap = Math.min(GAME.MAX_MODULE_EXCEPTIONAL_BALLS, colorCost(c, GAME.MAX_MODULE_BONUS));
    return colorBonus(c, Math.max(0, Math.min(avail, hardCap)));
  };
  const overCap = (c, balls) => balls > colorCost(c, GAME.MAX_MODULE_BONUS);
  const effectiveBonus = (base, gb) => (base <= 0 ? 0 : Math.max(base, Math.round(base * (1 + gb * GAME.MODULE_GREEN_MULTIPLIER_PER_BONUS))));
  function ballRule(c) {
    switch (c) {
      case 'red': return `Module level: ${f(redCost(1))} red, then x${GAME.CRAFT_RED_FACTOR} each level`;
      case 'yellow': return `-1 base energy cost: ${f(colorCost('yellow', 1))} yellow, then x${GAME.CRAFT_RED_FACTOR}`;
      case 'green': return `+${f(Math.round(GAME.MODULE_GREEN_MULTIPLIER_PER_BONUS * 100))}% output: ${f(colorCost('green', 1))} green, then x${GAME.CRAFT_RED_FACTOR}`;
      default: return '';
    }
  }

  let loading = true, noShip = false;
  let have = { red: 0, yellow: 0, green: 0, purple: 0 };
  let slot = SHIP_SLOT_OPTIONS[0]?.value || '';
  let name = '';
  let levels = { red: 0, yellow: 0, green: 0 };

  onMount(async () => {
    await loadShip();
    if (!S.ship) { noShip = true; loading = false; return; }
    const items = await getShipInventory(S.ship.id);
    have = { red: ballQty(items, 'red'), yellow: ballQty(items, 'yellow'), green: ballQty(items, 'green'), purple: ballQty(items, 'purple') };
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

  $: maxLvl = { red: colorBonus('red', have.red), yellow: sliderMax('yellow', have.yellow), green: sliderMax('green', have.green) };
  $: costs = { red: redCost(levels.red), yellow: colorCost('yellow', levels.yellow), green: colorCost('green', levels.green) };
  $: total = costs.red + costs.yellow + costs.green;
  $: overExceptional = total > GAME.MAX_MODULE_EXCEPTIONAL_BALLS;
  $: attemptingExceptional = total > GAME.MAX_MODULE_TOTAL_BALLS && !overExceptional;
  $: totalClass = overExceptional ? 'forge-bonus-none' : attemptingExceptional ? 'forge-bonus-warn' : total > 0 ? 'forge-bonus-ok' : '';
  $: warn = overExceptional
    ? { cls: 'forge-exceptional-over', text: `Exceeds absolute cap (max ${f(GAME.MAX_MODULE_EXCEPTIONAL_BALLS)} balls)` }
    : attemptingExceptional
    ? { cls: 'forge-exceptional-active', text: `EXCEPTIONAL attempt — ${f(Math.round(GAME.EXCEPTIONAL_CHANCE * 100))}% chance · ${f(100 - Math.round(GAME.EXCEPTIONAL_CHANCE * 100))}% balls lost` }
    : null;
  // Structured preview (kind drives the declarative markup: plain / strong / muted line).
  $: preview = (() => {
    if (levels.red <= 0) return { cls: '', lines: [{ text: `Needs at least ${f(redCost(1))} red balls to forge a module.`, kind: 'plain' }] };
    const bonus = levels.red;
    const texts = [`Module level +${f(bonus)} · ${f(costs.red)} red${bonus >= GAME.MAX_MODULE_BONUS ? ' (max)' : ''}`];
    const yb = levels.yellow > 0 ? colorBonus('yellow', costs.yellow) : 0;
    const gb = levels.green > 0 ? colorBonus('green', costs.green) : 0;
    const eff = effectiveBonus(bonus, gb);
    if (eff !== bonus) texts.push(`Effective output +${f(eff)}`);
    if (yb > 0) texts.push(`Base energy cost -${f(yb)} (yellow x${f(yb)})`);
    if (gb > 0) texts.push(`Amplifier +${f(Math.round(gb * GAME.MODULE_GREEN_MULTIPLIER_PER_BONUS * 100))}% output (green x${f(gb)})`);
    return { cls: 'forge-bonus-ok', lines: texts.map((text, i) => ({ text, kind: i === 0 ? 'strong' : 'muted' })) };
  })();

  // Module crafting can be switched off server-side (MODULE_CRAFTING_ENABLED, served via GAME at boot):
  // the module section is hidden and only the terminal sections below remain.
  const craftingEnabled = !!GAME.MODULE_CRAFTING_ENABLED;

  let crafting = false;
  async function craft(e) {
    if (!name.trim()) { showTopAlert('err', 'Enter a module name'); return; }
    if (levels.red < 1) { showTopAlert('err', `Need at least ${f(redCost(1))} red balls`); return; }
    if (total > GAME.MAX_MODULE_EXCEPTIONAL_BALLS) {
      showTopAlert('err', `Total balls exceed absolute cap (${f(total)} > ${f(GAME.MAX_MODULE_EXCEPTIONAL_BALLS)})`); return;
    }
    for (const c of ['yellow', 'green']) {
      if (overCap(c, costs[c])) {
        showTopAlert('err', `Too many ${c} balls (max +${f(GAME.MAX_MODULE_BONUS)}, use at most ${f(colorCost(c, GAME.MAX_MODULE_BONUS))})`); return;
      }
    }
    crafting = true;
    await withBtn(e.currentTarget, async () => {
      const r = await api('POST', `/ships/${S.ship.id}/upgrade-module`, { slot, name: name.trim(), red: costs.red, yellow: costs.yellow, green: costs.green });
      levels = { red: 0, yellow: 0, green: 0 };
      name = '';
      if (r.action === 'craft_failed') showTopAlert('err', 'Exceptional craft failed — balls lost');
      else if (r.exceptional) showTopAlert('ok', `EXCEPTIONAL module forged: ${r.name} +${f(r.bonus)}`);
      else showTopAlert('ok', `Forged ${r.name} +${f(r.bonus)}`);
    });
    crafting = false;
  }
</script>

{#if loading}
  <div class="section text-muted">LOADING FORGE…</div>
{:else if noShip}
  <div class="section text-muted">NO SHIP FOUND</div>
{:else}
  {#if craftingEnabled}
  <div class="section forge-section">
    <div class="card-title">FORGE</div>
    <div class="forge-card">
      <div class="forge-intro">
        <strong>Build one ship module from balls.</strong>
        <span>Red balls create the base level. Other colors add extra traits. Above {f(GAME.MAX_MODULE_TOTAL_BALLS)} total balls becomes an Exceptional attempt.</span>
      </div>

      <div class="forge-step">
        <div class="forge-step-head">
          <span class="forge-step-index">1</span>
          <div>
            <div class="forge-step-title">Choose the module</div>
            <div class="forge-step-sub">Pick the ship slot and name the module to forge.</div>
          </div>
        </div>
        <div class="forge-module-grid">
          <div class="form-group forge-slot-group">
            <!-- svelte-ignore a11y_label_has_associated_control -->
            <label>Slot</label>
            <div class="forge-slot-picker" role="radiogroup" aria-label="Module slot">
              {#each SHIP_SLOT_OPTIONS as o}
                {@const meta = SLOT_META[o.value] || { icon: 'gear', hint: 'Module slot' }}
                <button type="button" class="forge-slot-choice" class:is-active={slot === o.value}
                  role="radio" aria-checked={slot === o.value} on:click={() => (slot = o.value)}>
                  <span class="forge-slot-choice-icon"><Icon name={meta.icon} /></span>
                  <span class="forge-slot-choice-copy">
                    <span class="forge-slot-choice-name">{o.label}</span>
                    <span class="forge-slot-choice-hint">{meta.hint}</span>
                  </span>
                </button>
              {/each}
            </div>
          </div>
          <div class="form-group">
            <label for="forge-name">Name</label>
            <input id="forge-name" type="text" bind:value={name} placeholder="Module name" maxlength="32">
          </div>
        </div>
      </div>

      <div class="forge-step">
        <div class="forge-step-head">
          <span class="forge-step-index">2</span>
          <div>
            <div class="forge-step-title">Add materials</div>
            <div class="forge-step-sub">Each color has a different effect. Enter how many balls to use as materials.</div>
          </div>
        </div>
        <div class="forge-ball-list">
          {#each COLORS as c}
            <div class="forge-ball-row forge-ball-row-{c}">
              <div class="forge-ball-main">
                <div class="forge-ball-title"><BallSwatch color={c} cls="cost-ball" /> <strong>{LABELS[c]}</strong> <span>{TITLES[c]}</span></div>
                <div class="forge-ball-rule">{ballRule(c)}</div>
                <div class="forge-ball-have">Available {f(have[c])}</div>
              </div>
              <div class="forge-ball-slider-wrap">
                <div class="forge-ball-slider-value">{f(costs[c])}</div>
                <input type="range" class="forge-ball-input forge-ball-slider" class:input-error={overCap(c, costs[c])}
                  min="0" max={maxLvl[c]} step="1" bind:value={levels[c]}
                  style="--forge-fill: {maxLvl[c] > 0 ? Math.max(0, Math.min(100, (levels[c] / maxLvl[c]) * 100)) : 0}%">
                <div class="forge-ball-slider-max">max lvl {f(maxLvl[c])}</div>
              </div>
            </div>
          {/each}
        </div>
      </div>

      <div class="forge-step forge-result-step">
        <div class="forge-step-head">
          <span class="forge-step-index">3</span>
          <div>
            <div class="forge-step-title">Result preview</div>
            <div class="forge-step-sub">Review the module before forging.</div>
          </div>
        </div>
        <div class="forge-total-box {totalClass}">Materials: {f(total)} / {f(GAME.MAX_MODULE_TOTAL_BALLS)} balls</div>
        {#if warn}<div class="forge-exceptional-warn {warn.cls}">{warn.text}</div>{/if}
        <div class="forge-bonus-preview {preview.cls}">{#each preview.lines as l, i}{#if i > 0}<br>{/if}{#if l.kind === 'strong'}<strong>{l.text}</strong>{:else if l.kind === 'muted'}<span class="text-muted">{l.text}</span>{:else}{l.text}{/if}{/each}</div>
      </div>

      <button class="btn btn-primary btn-full forge-primary-action" on:click={craft} disabled={crafting}>FORGE MODULE</button>
    </div>
  </div>
  {/if}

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
