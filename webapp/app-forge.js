import {
  S, api, register, el, main, withScreen, withBtn, showTopAlert,
  loadShip, getShipInventory, SHIP_SLOT_OPTIONS, esc, rtsIcon, ballColorSwatch, ballQty,
} from './app-core.js';

const _MAX_MODULE_BONUS              = 6;
const _MAX_MODULE_TOTAL_BALLS        = 60_000;
const _MAX_MODULE_EXCEPTIONAL_BALLS  = 90_000;
const _EXCEPTIONAL_CHANCE            = 0.20;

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
const _CRAFT_RED_PER_BONUS           = 3_600;
const _CRAFT_YELLOW_PER_BONUS = 5_000;
const _CRAFT_ORANGE_PER_BONUS = 7_000;
const _CRAFT_BLUE_PER_BONUS   = 10_000;
const _CRAFT_GREEN_PER_BONUS  = 18_000;

const _BALL_COLORS = ['red', 'yellow', 'orange', 'blue', 'green'];
const _BALL_LABELS = { red: 'Red', yellow: 'Yellow', orange: 'Orange', blue: 'Blue', green: 'Green' };
const _BALL_RATES  = {
  red:    _CRAFT_RED_PER_BONUS,
  yellow: _CRAFT_YELLOW_PER_BONUS,
  orange: _CRAFT_ORANGE_PER_BONUS,
  blue:   _CRAFT_BLUE_PER_BONUS,
  green:  _CRAFT_GREEN_PER_BONUS,
};

const _BALL_EFFECTS = {
  red:    { title: 'Base power',   rule: '+1 module level every 3,600 red balls' },
  yellow: { title: 'Energy',       rule: '+10 energy/seconds every 5,000 yellow balls' },
  orange: { title: 'Combat',       rule: '+1 attack/defense every 7,000 orange balls' },
  blue:   { title: 'Speed',        rule: '+1 speed every 10,000 blue balls' },
  green:  { title: 'Repair',       rule: '+1 HP regen/min every 18,000 green balls' },
};

function _fmt(n) { return n.toLocaleString(); }

function _sliderMax(color, available) {
  const hardCap = color === 'red'
    ? _MAX_MODULE_EXCEPTIONAL_BALLS
    : _MAX_MODULE_BONUS * _BALL_RATES[color];
  const capped = Math.max(0, Math.min(available, hardCap));
  return Math.floor(capped / _BALL_RATES[color]) * _BALL_RATES[color];
}

function _colorBonus(color, balls) {
  if (balls <= 0) return 0;
  return Math.min(_MAX_MODULE_BONUS, Math.floor(balls / _BALL_RATES[color]));
}

function _colorOverCap(color, balls) {
  return balls > 0 && Math.floor(balls / _BALL_RATES[color]) > _MAX_MODULE_BONUS;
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
        <div class="card-title">FORGE MODULE</div>
        <div class="card forge-card">
          <div class="forge-intro">
            <strong>Build one ship module from balls.</strong>
            <span>Red balls create the base level. Other colors add extra traits. Above ${_fmt(_MAX_MODULE_TOTAL_BALLS)} total balls becomes an Exceptional attempt.</span>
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
                <input type="text" id="forge-name" placeholder="Module name" maxlength="64">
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
                const max = _sliderMax(c, have[c]);
                return `
                  <div class="forge-ball-row forge-ball-row-${c}">
                    <div class="forge-ball-main">
                      <div class="forge-ball-title">${ballColorSwatch(c, 'cost-ball')} <strong>${_BALL_LABELS[c]}</strong> <span>${esc(_BALL_EFFECTS[c].title)}</span></div>
                      <div class="forge-ball-rule">${esc(_BALL_EFFECTS[c].rule)}</div>
                      <div class="forge-ball-have">Available ${_fmt(have[c])}</div>
                    </div>
                    <div class="forge-ball-slider-wrap">
                      <div class="forge-ball-slider-value" id="forge-ball-${c}-value">0</div>
                      <input type="range" id="forge-ball-${c}" class="forge-ball-input forge-ball-slider" min="0" max="${max}" step="${_BALL_RATES[c]}" value="0" aria-label="${_BALL_LABELS[c]} balls to use">
                      <div class="forge-ball-slider-max">max ${_fmt(max)}</div>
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
            <div id="forge-total" class="forge-total-box">Materials: 0 / ${_fmt(_MAX_MODULE_TOTAL_BALLS)} balls</div>
            <div id="forge-exceptional-warn" class="forge-exceptional-warn" style="display:none"></div>
            <div id="forge-preview" class="forge-bonus-preview">Needs at least ${_fmt(_CRAFT_RED_PER_BONUS)} red balls to forge a module.</div>
          </div>

          <button class="btn btn-primary btn-full forge-primary-action" id="forge-craft-btn">FORGE MODULE</button>
        </div>
      </div>

      ${'' /* Create Item is intentionally hidden for now. This feature is planned for a later development phase. */}
    `;

    const updatePreview = () => {
      const slot   = el('forge-slot').value;
      const red    = parseInt(el('forge-ball-red').value)    || 0;
      const yellow = parseInt(el('forge-ball-yellow').value) || 0;
      const orange = parseInt(el('forge-ball-orange').value) || 0;
      const blue   = parseInt(el('forge-ball-blue').value)   || 0;
      const green  = parseInt(el('forge-ball-green').value)  || 0;

      // Keep slider labels in sync and highlight over-cap values if a browser restores stale input values.
      for (const c of _BALL_COLORS) {
        const input = el(`forge-ball-${c}`);
        const value = parseInt(input.value) || 0;
        const label = el(`forge-ball-${c}-value`);
        if (label) label.textContent = _fmt(value);
        const max = parseInt(input.max) || 0;
        input.style.setProperty('--forge-fill', max > 0 ? `${Math.max(0, Math.min(100, (value / max) * 100))}%` : '0%');
        input.classList.toggle('input-error', c === 'red'
          ? red > _MAX_MODULE_BONUS * _CRAFT_RED_PER_BONUS
          : _colorOverCap(c, value));
      }

      // Total counter
      const total = red + yellow + orange + blue + green;
      const totalEl = el('forge-total');
      const overExceptionalCap = total > _MAX_MODULE_EXCEPTIONAL_BALLS;
      const attemptingExceptional = total > _MAX_MODULE_TOTAL_BALLS && !overExceptionalCap;
      totalEl.textContent = `Materials: ${_fmt(total)} / ${_fmt(_MAX_MODULE_TOTAL_BALLS)} balls`;
      totalEl.className = `forge-total-box${overExceptionalCap ? ' forge-bonus-none' : attemptingExceptional ? ' forge-bonus-warn' : total > 0 ? ' forge-bonus-ok' : ''}`;

      const warnEl = el('forge-exceptional-warn');
      if (overExceptionalCap) {
        warnEl.textContent = `Exceeds absolute cap (max ${_fmt(_MAX_MODULE_EXCEPTIONAL_BALLS)} balls)`;
        warnEl.className = 'forge-exceptional-warn forge-exceptional-over';
        warnEl.style.display = '';
      } else if (attemptingExceptional) {
        warnEl.textContent = `EXCEPTIONAL attempt — ${Math.round(_EXCEPTIONAL_CHANCE * 100)}% chance · ${100 - Math.round(_EXCEPTIONAL_CHANCE * 100)}% balls lost`;
        warnEl.className = 'forge-exceptional-warn forge-exceptional-active';
        warnEl.style.display = '';
      } else {
        warnEl.style.display = 'none';
      }

      const preview = el('forge-preview');
      if (red < _CRAFT_RED_PER_BONUS) {
        preview.textContent = `Needs at least ${_fmt(_CRAFT_RED_PER_BONUS)} red balls to forge a module.`;
        preview.className = 'forge-bonus-preview';
        return;
      }

      const bonus = Math.min(_MAX_MODULE_BONUS, Math.floor(red / _CRAFT_RED_PER_BONUS));
      const lines = [`Module level +${bonus}${Math.floor(red / _CRAFT_RED_PER_BONUS) > _MAX_MODULE_BONUS ? ' (max)' : ''}`];

      const yb = _colorBonus('yellow', yellow);
      if (yb > 0) lines.push(`Energy production +${yb * 10}/seconds (yellow ×${yb})`);

      const ob = _colorBonus('orange', orange);
      if (ob > 0) {
        if (slot === 'weapon')  lines.push(`Attack +${ob} (orange ×${ob})`);
        else if (slot === 'shields') lines.push(`Defense +${ob} (orange ×${ob})`);
        else                    lines.push(`Attack & defense +${ob} (orange ×${ob})`);
      }

      const bb = _colorBonus('blue', blue);
      if (bb > 0) lines.push(`Speed +${bb} (blue ×${bb})`);

      const gb = _colorBonus('green', green);
      if (gb > 0) lines.push(`HP regen +${gb}/min (green ×${gb})`);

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
      const red    = parseInt(el('forge-ball-red').value)    || 0;
      const yellow = parseInt(el('forge-ball-yellow').value) || 0;
      const orange = parseInt(el('forge-ball-orange').value) || 0;
      const blue   = parseInt(el('forge-ball-blue').value)   || 0;
      const green  = parseInt(el('forge-ball-green').value)  || 0;

      if (!name) { showTopAlert('err', 'Enter a module name'); return; }
      if (red < _CRAFT_RED_PER_BONUS) {
        showTopAlert('err', `Need at least ${_fmt(_CRAFT_RED_PER_BONUS)} red balls`);
        return;
      }
      const totalBalls = red + yellow + orange + blue + green;
      if (totalBalls > _MAX_MODULE_EXCEPTIONAL_BALLS) {
        showTopAlert('err', `Total balls exceed absolute cap (${_fmt(totalBalls)} > ${_fmt(_MAX_MODULE_EXCEPTIONAL_BALLS)})`);
        return;
      }
      for (const [c, v] of [['yellow', yellow], ['orange', orange], ['blue', blue], ['green', green]]) {
        if (_colorOverCap(c, v)) {
          showTopAlert('err', `Too many ${c} balls (max +${_MAX_MODULE_BONUS}, use at most ${_fmt(_MAX_MODULE_BONUS * _BALL_RATES[c])})`);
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
          showTopAlert('ok', `EXCEPTIONAL module forged: ${esc(r.name)} +${r.bonus}`);
        } else {
          showTopAlert('ok', `Forged ${esc(r.name)} +${r.bonus}`);
        }
      });
    }, { signal: S.screenAbort.signal });

    // Create Item is intentionally disabled for now. This feature is planned for a later development phase.
  });
});
