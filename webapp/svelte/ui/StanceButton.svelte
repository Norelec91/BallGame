<script>
  // Reactive combat-stance button — replaces stanceButtonHtml() (the HTML string) AND wireStanceButton()
  // (the el(id).onclick / textContent wiring). Reads the stance from $ship and toggles it via the API.
  import { S, api, showTopAlert, withBtn } from '../../lib/app-core.js';
  import { sStore } from '../store.js';
  import { STANCE_LABELS, STANCE_BONUS_LABELS, DEFAULT_STANCE, nextStance } from '../../lib/stance.js';

  export let style = '';

  const ship = sStore('ship');
  $: stance = $ship?.stance || DEFAULT_STANCE;
  $: label = STANCE_LABELS[stance] || STANCE_LABELS[DEFAULT_STANCE];
  $: bonus = STANCE_BONUS_LABELS[stance] || STANCE_BONUS_LABELS[DEFAULT_STANCE];

  let btn;
  function toggle() {
    if (!S.ship?.id) { showTopAlert('err', 'No active ship'); return; }
    withBtn(btn, async () => {
      const next = nextStance(S.ship.stance);
      await api('POST', `/ships/${S.ship.id}/set-stance`, { stance: next });
      S.ship.stance = next;   // deep-reactive S notifies $ship on this nested write
    });
  }
</script>

<button bind:this={btn} class="btn btn-ghost stance-btn" type="button" data-stance={stance}
  title="Toggle combat stance: {label}" {style} on:click={toggle}>
  <span class="stance-btn-name">STANCE: <strong>{label}</strong></span>
  <span class="stance-bonus">{bonus}</span>
</button>
