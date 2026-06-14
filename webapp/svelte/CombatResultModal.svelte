<script>
  // Combat result modal, rendered from S.combatResult (set by app-core's openCombatResultModal).
  import { sStore } from './store.js';
  import { S, fmtNumber } from '../lib/app-core.js';
  import Icon from './ui/Icon.svelte';

  const cr = sStore('combatResult');
  function close() { S.combatResult = null; }
  $: lootText = $cr?.loot
    ? ($cr.loot.length ? $cr.loot.map((it) => `${fmtNumber(it.quantity)}x ${it.item_name}`).join(', ') : 'nothing')
    : null;
</script>

{#if $cr}
  <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
  <div class="rts-modal attack-preview-modal open" on:click={(e) => { if (e.currentTarget === e.target) close(); }}>
    <div class="rts-modal-box">
      <div class="rts-modal-header">
        <div class="rts-modal-title"><span class="rts-modal-title-text">{$cr.title}</span></div>
        <button class="btn btn-ghost btn-icon rts-modal-close combat-result-close" type="button" aria-label="Close" on:click={close}><Icon name="close" /></button>
      </div>
      <div class="rts-modal-body">
        <div class="attack-preview-panel">
          <div class="attack-preview-success attack-preview-success-{$cr.tone}"><strong>{$cr.outcomeLabel}</strong></div>
          {#each $cr.rows as [label, value]}
            <div class="attack-preview-stat"><span>{label}</span><strong>{value}</strong></div>
          {/each}
          {#if lootText !== null}
            <div class="attack-preview-stat"><span>Loot</span><strong>{lootText}</strong></div>
          {/if}
        </div>
        {#if $cr.action}
          <button class="btn btn-primary btn-full" type="button" style="margin-top:12px" on:click={$cr.action.onClick}>
            <Icon name="planet" /> {$cr.action.label}
          </button>
        {/if}
      </div>
    </div>
  </div>
{/if}
