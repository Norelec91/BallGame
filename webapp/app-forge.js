import {
  S, api, register, el, main, withScreen, withBtn, showTopAlert,
  loadShip, getShipInventory, SHIP_SLOT_OPTIONS, esc, rtsIcon, ballColorSwatch, ballQty, GAME,
  fmtNumber,
} from './app-core.js';

const _FORGE_SLOT_META = {
  generator: { icon: 'generator', hint: 'Energy output' },
  battery: { icon: 'battery', hint: 'Energy storage' },
  engine: { icon: 'engine', hint: 'Travel speed' },
  terraform: { icon: 'tool', hint: 'Planet work' },
  weapon: { icon: 'weapon', hint: 'Attack power' },
  shields: { icon: 'shield', hint: 'Defense power' },
  sensors: { icon: 'sensor', hint: 'Map range' },
  cloaking: { icon: 'cloak', hint: 'Stealth' },
};

const _BALL_COLORS = ['red', 'yellow', 'orange', 'blue', 'green'];
const _BALL_LABELS = { red: 'Red', yellow: 'Yellow', orange: 'Orange', blue: 'Blue', green: 'Green' };
// Balls-per-bonus rate for each color comes from the backend (GAME) so the
// forge always charges what the server expects. Read at call time, not at load.
const _RATE_KEY = {
  red:    'CRAFT_RED_PER_BONUS',
  yellow: 'CRAFT_YELLOW_PER_BONUS',
  orange: 'CRAFT_ORANGE_PER_BONUS',
  blue:   'CRAFT_BLUE_PER_BONUS',
  green:  'CRAFT_GREEN_PER_BONUS',
};
function _ballRate(color) { return GAME[_RATE_KEY[color]]; }

function _craftColorCost(color, bonus) {
  return bonus <= 0 ? 0 : Math.round(_ballRate(color) * Math.pow(GAME.CRAFT_RED_FACTOR, bonus - 1));
}

// Red is geometric (mirrors ship upgrades): a level-N module costs base × factor^(N-1).
function _craftRedCost(bonus) {
  return _craftColorCost('red', bonus);
}
function _craftColorBonus(color, balls) {
  let b = 0;
  while (b < GAME.MAX_MODULE_BONUS && balls >= _craftColorCost(color, b + 1)) b++;
  return b;
}
function _craftRedBonus(red) {
  return _craftColorBonus('red', red);
}

const _BALL_TITLES = { red: 'Base power', yellow: 'Efficiency', orange: 'Overclock', blue: 'Speed', green: 'Amplifier' };
// Build the per-color rule text from the live rates so the words match the cost.
function _ballRule(color) {
  switch (color) {
    case 'red':    return `Module level: ${_fmt(_craftRedCost(1))} red, then x${GAME.CRAFT_RED_FACTOR} each level`;
    case 'yellow': return `-1 base energy cost: ${_fmt(_craftColorCost('yellow', 1))} yellow, then x${GAME.CRAFT_RED_FACTOR}`;
    case 'orange': return `+${_fmt(Math.round(GAME.MODULE_ORANGE_OVERCLOCK_PER_BONUS * 100))}% output, +1 strain: ${_fmt(_craftColorCost('orange', 1))} orange, then x${GAME.CRAFT_RED_FACTOR}`;
    case 'blue':   return `+1 movement speed: ${_fmt(_craftColorCost('blue', 1))} blue, then x${GAME.CRAFT_RED_FACTOR}`;
    case 'green':  return `+${_fmt(Math.round(GAME.MODULE_GREEN_MULTIPLIER_PER_BONUS * 100))}% output: ${_fmt(_craftColorCost('green', 1))} green, then x${GAME.CRAFT_RED_FACTOR}`;
    default:       return '';
  }
}

function _fmt(n) { return fmtNumber(n); }

function _sliderMax(color, available) {
  const hardCap = Math.min(GAME.MAX_MODULE_EXCEPTIONAL_BALLS, _craftColorCost(color, GAME.MAX_MODULE_BONUS));
  const capped = Math.max(0, Math.min(available, hardCap));
  return _craftColorBonus(color, capped);
}

function _colorBonus(color, balls) {
  if (balls <= 0) return 0;
  return _craftColorBonus(color, balls);
}

function _colorOverCap(color, balls) {
  return balls > _craftColorCost(color, GAME.MAX_MODULE_BONUS);
}

function _effectiveModuleBonus(base, greenBonus, orangeBonus) {
  if (base <= 0) return 0;
  const greenMult = 1 + greenBonus * GAME.MODULE_GREEN_MULTIPLIER_PER_BONUS;
  const orangeMult = 1 + orangeBonus * GAME.MODULE_ORANGE_OVERCLOCK_PER_BONUS;
  return Math.max(base, Math.round(base * greenMult * orangeMult));
}

function _overclockStrain(orangeBonus) {
  return Math.max(0, orangeBonus);
}

register('forge', async () => {
  await withScreen(async () => {
    await loadShip();
    if (!S.ship) {
      main().innerHTML = `<div class="section"><p class="text-muted">No ship available.</p></div>`;
      return;
    }

    const holdItems = await getShipInventory(S.ship.id);
    const have = {};
    for (const c of _BALL_COLORS) have[c] = ballQty(holdItems, c);

    main().innerHTML = `
      <div class="section forge-section">
        <div class="card-title">FORGE</div>
        <div class="forge-card">
          <div class="forge-intro">
            <strong>Build one ship module from balls.</strong>
            <span>Red balls create the base level. Other colors add extra traits. Above ${_fmt(GAME.MAX_MODULE_TOTAL_BALLS)} total balls becomes an Exceptional attempt.</span>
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
                <label>Slot</label>
                <input type="hidden" id="forge-slot" value="${esc(SHIP_SLOT_OPTIONS[0]?.value || '')}">
                <div class="forge-slot-picker" role="radiogroup" aria-label="Module slot">
                  ${SHIP_SLOT_OPTIONS.map((o, i) => {
                    const meta = _FORGE_SLOT_META[o.value] || { icon: 'gear', hint: 'Module slot' };
                    return `
                      <button type="button" class="forge-slot-choice${i === 0 ? ' is-active' : ''}" data-slot="${esc(o.value)}" role="radio" aria-checked="${i === 0 ? 'true' : 'false'}">
                        <span class="forge-slot-choice-icon">${rtsIcon(meta.icon)}</span>
                        <span class="forge-slot-choice-copy">
                          <span class="forge-slot-choice-name">${esc(o.label)}</span>
                          <span class="forge-slot-choice-hint">${esc(meta.hint)}</span>
                        </span>
                      </button>
                    `;
                  }).join('')}
                </div>
              </div>
              <div class="form-group">
                <label>Name</label>
                <input type="text" id="forge-name" placeholder="Module name" maxlength="32">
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
              ${_BALL_COLORS.map(c => {
                if (c === 'red') {
                  // Red picks the module level directly; the geometric red-ball cost is shown.
                  const maxBonus = _craftRedBonus(have.red);
                  return `
                  <div class="forge-ball-row forge-ball-row-red">
                    <div class="forge-ball-main">
                      <div class="forge-ball-title">${ballColorSwatch('red', 'cost-ball')} <strong>${_BALL_LABELS.red}</strong> <span>${esc(_BALL_TITLES.red)}</span></div>
                      <div class="forge-ball-rule">${esc(_ballRule('red'))}</div>
                      <div class="forge-ball-have">Available ${_fmt(have.red)}</div>
                    </div>
                    <div class="forge-ball-slider-wrap">
                      <div class="forge-ball-slider-value" id="forge-ball-red-value">${_fmt(0)}</div>
                      <input type="range" id="forge-ball-red" class="forge-ball-input forge-ball-slider" min="0" max="${maxBonus}" step="1" value="0" aria-label="Module level from red balls">
                      <div class="forge-ball-slider-max">max lvl ${_fmt(maxBonus)}</div>
                    </div>
                  </div>
                `;
                }
                const maxBonus = _sliderMax(c, have[c]);
                return `
                  <div class="forge-ball-row forge-ball-row-${c}">
                    <div class="forge-ball-main">
                      <div class="forge-ball-title">${ballColorSwatch(c, 'cost-ball')} <strong>${_BALL_LABELS[c]}</strong> <span>${esc(_BALL_TITLES[c])}</span></div>
                      <div class="forge-ball-rule">${esc(_ballRule(c))}</div>
                      <div class="forge-ball-have">Available ${_fmt(have[c])}</div>
                    </div>
                    <div class="forge-ball-slider-wrap">
                      <div class="forge-ball-slider-value" id="forge-ball-${c}-value">${_fmt(0)}</div>
                      <input type="range" id="forge-ball-${c}" class="forge-ball-input forge-ball-slider" min="0" max="${maxBonus}" step="1" value="0" aria-label="${_BALL_LABELS[c]} bonus level">
                      <div class="forge-ball-slider-max">max lvl ${_fmt(maxBonus)}</div>
                    </div>
                  </div>
                `;
              }).join('')}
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
            <div id="forge-total" class="forge-total-box">Materials: ${_fmt(0)} / ${_fmt(GAME.MAX_MODULE_TOTAL_BALLS)} balls</div>
            <div id="forge-exceptional-warn" class="forge-exceptional-warn" style="display:none"></div>
            <div id="forge-preview" class="forge-bonus-preview">Needs at least ${_fmt(GAME.CRAFT_RED_PER_BONUS)} red balls to forge a module.</div>
          </div>

          <button class="btn btn-primary btn-full forge-primary-action" id="forge-craft-btn">FORGE MODULE</button>
        </div>
      </div>

      ${'' /* Create Item is intentionally hidden for now. This feature is planned for a later development phase. */}
    `;

    const updatePreview = () => {
      const redLevel = parseInt(el('forge-ball-red').value)  || 0;
      const red    = _craftRedCost(redLevel);
      const yellowLevel = parseInt(el('forge-ball-yellow').value) || 0;
      const orangeLevel = parseInt(el('forge-ball-orange').value) || 0;
      const blueLevel   = parseInt(el('forge-ball-blue').value)   || 0;
      const greenLevel  = parseInt(el('forge-ball-green').value)  || 0;
      const yellow = _craftColorCost('yellow', yellowLevel);
      const orange = _craftColorCost('orange', orangeLevel);
      const blue   = _craftColorCost('blue',   blueLevel);
      const green  = _craftColorCost('green',  greenLevel);

      // Keep slider labels in sync and highlight over-cap values if a browser restores stale input values.
      for (const c of _BALL_COLORS) {
        const input = el(`forge-ball-${c}`);
        const value = parseInt(input.value) || 0;
        const label = el(`forge-ball-${c}-value`);
        const max = parseInt(input.max) || 0;
        input.style.setProperty('--forge-fill', max > 0 ? `${Math.max(0, Math.min(100, (value / max) * 100))}%` : '0%');
        const cost = _craftColorCost(c, value);
        if (label) label.textContent = _fmt(cost);
        input.classList.toggle('input-error', _colorOverCap(c, cost));
      }

      // Total counter
      const total = red + yellow + orange + blue + green;
      const totalEl = el('forge-total');
      const overExceptionalCap = total > GAME.MAX_MODULE_EXCEPTIONAL_BALLS;
      const attemptingExceptional = total > GAME.MAX_MODULE_TOTAL_BALLS && !overExceptionalCap;
      totalEl.textContent = `Materials: ${_fmt(total)} / ${_fmt(GAME.MAX_MODULE_TOTAL_BALLS)} balls`;
      totalEl.className = `forge-total-box${overExceptionalCap ? ' forge-bonus-none' : attemptingExceptional ? ' forge-bonus-warn' : total > 0 ? ' forge-bonus-ok' : ''}`;

      const warnEl = el('forge-exceptional-warn');
      if (overExceptionalCap) {
        warnEl.textContent = `Exceeds absolute cap (max ${_fmt(GAME.MAX_MODULE_EXCEPTIONAL_BALLS)} balls)`;
        warnEl.className = 'forge-exceptional-warn forge-exceptional-over';
        warnEl.style.display = '';
      } else if (attemptingExceptional) {
        warnEl.textContent = `EXCEPTIONAL attempt — ${_fmt(Math.round(GAME.EXCEPTIONAL_CHANCE * 100))}% chance · ${_fmt(100 - Math.round(GAME.EXCEPTIONAL_CHANCE * 100))}% balls lost`;
        warnEl.className = 'forge-exceptional-warn forge-exceptional-active';
        warnEl.style.display = '';
      } else {
        warnEl.style.display = 'none';
      }

      const preview = el('forge-preview');
      if (redLevel <= 0) {
        preview.textContent = `Needs at least ${_fmt(_craftRedCost(1))} red balls to forge a module.`;
        preview.className = 'forge-bonus-preview';
        return;
      }

      const bonus = redLevel;
      const lines = [`Module level +${_fmt(bonus)} · ${_fmt(red)} red${bonus >= GAME.MAX_MODULE_BONUS ? ' (max)' : ''}`];

      const yb = _colorBonus('yellow', yellow);
      const ob = _colorBonus('orange', orange);
      const bb = _colorBonus('blue', blue);
      const gb = _colorBonus('green', green);
      const effectiveBonus = _effectiveModuleBonus(bonus, gb, ob);
      const overclockPct = Math.round(ob * GAME.MODULE_ORANGE_OVERCLOCK_PER_BONUS * 100);
      const amplifyPct = Math.round(gb * GAME.MODULE_GREEN_MULTIPLIER_PER_BONUS * 100);
      const strain = _overclockStrain(ob);

      if (effectiveBonus !== bonus) lines.push(`Effective output +${_fmt(effectiveBonus)}`);
      if (yb > 0) lines.push(`Base energy cost -${_fmt(yb)} (yellow x${_fmt(yb)})`);

      if (gb > 0) lines.push(`Amplifier +${_fmt(amplifyPct)}% output (green x${_fmt(gb)})`);

      if (ob > 0) lines.push(`Overclock +${_fmt(overclockPct)}% output, +${_fmt(ob)} strain (orange x${_fmt(ob)})`);

      if (bb > 0) lines.push(`Movement speed +${_fmt(bb)} (blue x${_fmt(bb)})`);
      if (ob > 0) lines.push(`Overclock energy strain +${_fmt(strain)}`);

      preview.innerHTML = lines.map((l, i) => i === 0
        ? `<strong>${esc(l)}</strong>`
        : `<span class="text-muted">${esc(l)}</span>`
      ).join('<br>');
      preview.className = 'forge-bonus-preview forge-bonus-ok';
    };

    for (const c of _BALL_COLORS) {
      el(`forge-ball-${c}`).addEventListener('input', updatePreview, { signal: S.screenAbort.signal });
    }
    for (const btn of document.querySelectorAll('.forge-slot-choice')) {
      btn.addEventListener('click', () => {
        el('forge-slot').value = btn.dataset.slot || '';
        for (const other of document.querySelectorAll('.forge-slot-choice')) {
          const active = other === btn;
          other.classList.toggle('is-active', active);
          other.setAttribute('aria-checked', active ? 'true' : 'false');
        }
        updatePreview();
      }, { signal: S.screenAbort.signal });
    }
    updatePreview();

    el('forge-craft-btn').addEventListener('click', async () => {
      const slot   = el('forge-slot').value;
      const name   = el('forge-name').value.trim();
      const redLevel = parseInt(el('forge-ball-red').value)  || 0;
      const red    = _craftRedCost(redLevel);
      const yellowLevel = parseInt(el('forge-ball-yellow').value) || 0;
      const orangeLevel = parseInt(el('forge-ball-orange').value) || 0;
      const blueLevel   = parseInt(el('forge-ball-blue').value)   || 0;
      const greenLevel  = parseInt(el('forge-ball-green').value)  || 0;
      const yellow = _craftColorCost('yellow', yellowLevel);
      const orange = _craftColorCost('orange', orangeLevel);
      const blue   = _craftColorCost('blue',   blueLevel);
      const green  = _craftColorCost('green',  greenLevel);

      if (!name) { showTopAlert('err', 'Enter a module name'); return; }
      if (redLevel < 1) {
        showTopAlert('err', `Need at least ${_fmt(_craftRedCost(1))} red balls`);
        return;
      }
      const totalBalls = red + yellow + orange + blue + green;
      if (totalBalls > GAME.MAX_MODULE_EXCEPTIONAL_BALLS) {
        showTopAlert('err', `Total balls exceed absolute cap (${_fmt(totalBalls)} > ${_fmt(GAME.MAX_MODULE_EXCEPTIONAL_BALLS)})`);
        return;
      }
      for (const [c, v] of [['yellow', yellow], ['orange', orange], ['blue', blue], ['green', green]]) {
        if (_colorOverCap(c, v)) {
          showTopAlert('err', `Too many ${c} balls (max +${_fmt(GAME.MAX_MODULE_BONUS)}, use at most ${_fmt(_craftColorCost(c, GAME.MAX_MODULE_BONUS))})`);
          return;
        }
      }

      await withBtn(el('forge-craft-btn'), async () => {
        const r = await api('POST', `/ships/${S.ship.id}/upgrade-module`, { slot, name, red, yellow, orange, blue, green });
        for (const c of _BALL_COLORS) el(`forge-ball-${c}`).value = '0';
        el('forge-name').value = '';
        updatePreview();
        if (r.action === 'craft_failed') {
          showTopAlert('err', 'Exceptional craft failed — balls lost');
        } else if (r.exceptional) {
          showTopAlert('ok', `EXCEPTIONAL module forged: ${esc(r.name)} +${_fmt(r.bonus)}`);
        } else {
          showTopAlert('ok', `Forged ${esc(r.name)} +${_fmt(r.bonus)}`);
        }
      });
    }, { signal: S.screenAbort.signal });

    // Create Item is intentionally disabled for now. This feature is planned for a later development phase.
  });
});
