<script>
  // Attack/Conquer preview modal, rendered from S.combatPreview (set by app-core's
  // openCombatPreviewModal, which keeps the Monte-Carlo math). Confirm runs the caller's onConfirm
  // (passed the confirm button for withBtn) then closes; errors surface as a top alert.
  import { sStore } from './store.js';
  import { S, showTopAlert, errorMessage } from '../lib/app-core.js';
  import Icon from './ui/Icon.svelte';

  const cp = sStore('combatPreview');
  let confirmBtnEl;
  function close() { S.combatPreview = null; }
  async function confirm() {
    const c = $cp;
    try {
      await c.onConfirm?.(confirmBtnEl, close);
      close();
    } catch (err) {
      showTopAlert('err', errorMessage(err, c.errorLabel));
    }
  }
</script>

{#if $cp}
  <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
  <div class="rts-modal attack-preview-modal open" on:click={(e) => { if (e.currentTarget === e.target) close(); }}>
    <div class="rts-modal-box">
      <div class="rts-modal-header">
        <div class="rts-modal-title">{$cp.title}</div>
        <button class="btn btn-ghost btn-icon rts-modal-close attack-preview-cancel" type="button" aria-label="Close" on:click={close}><Icon name="close" /></button>
      </div>
      <div class="rts-modal-body">
        <div class="attack-preview-panel">
          <div class="attack-preview-target">
            <div class="attack-preview-name">{$cp.targetName}</div>
            <div class="attack-preview-owner">Owner: {$cp.targetOwner}</div>
          </div>
          <div class="attack-preview-grid">
            <div class="attack-preview-side">
              <div class="attack-preview-side-title">Your ship</div>
              <div class="attack-preview-stat"><span>Hull</span><strong>{$cp.attacker.hp}</strong></div>
              <div class="attack-preview-stat"><span>Attack</span><strong>{$cp.attacker.attack}</strong></div>
              <div class="attack-preview-stat"><span>Defense</span><strong>{$cp.attacker.defense}</strong></div>
              <div class="attack-preview-stat"><span>Stance</span><strong>{$cp.attacker.stanceLabel}</strong></div>
            </div>
            <div class="attack-preview-vs">VS</div>
            <div class="attack-preview-side">
              <div class="attack-preview-side-title">{$cp.targetSideTitle}</div>
              {#each $cp.targetRows as [label, value]}
                <div class="attack-preview-stat"><span>{label}</span><strong>{value}</strong></div>
              {/each}
            </div>
          </div>
          <div class="attack-preview-success attack-preview-success-{$cp.success.tone}">
            <span>Success chance</span><strong>{$cp.success.label}</strong>
          </div>
          {#each $cp.warnings as w}<div class="attack-preview-warning">{w}</div>{/each}
        </div>
      </div>
      <div class="rts-modal-compose attack-preview-actions">
        <button class="btn {$cp.confirmClass} attack-preview-confirm" type="button" bind:this={confirmBtnEl} on:click={confirm}>{$cp.confirmLabel}</button>
      </div>
    </div>
  </div>
{/if}
