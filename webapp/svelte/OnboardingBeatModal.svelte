<script>
  // Scripted onboarding beat modals (climate / bio / harvest / claim) + the first-voyage finale —
  // the Svelte render of the former imperative DOM builders in app-core. app-core's maybeShow* /
  // queueOnboardingModalAfterGesture keep the one-time-per-player + gesture-armed + route-gating logic
  // and just set S.onboardingBeatModal to a uniform { beat, title, copy, stats, cta, closeOnBackdrop }.
  // Closing (X, the CTA, or — for the finale — the backdrop) clears that state. Backdrop clicks are
  // otherwise ignored so an accidental outside tap can't dismiss a tutorial step.
  import { sStore } from './store.js';
  import { S } from '../lib/app-core.js';
  import Icon from './ui/Icon.svelte';

  const beat = sStore('onboardingBeatModal');
  $: m = $beat;
  $: copyLines = m ? (Array.isArray(m.copy) ? m.copy : [m.copy]) : [];

  function close() { S.onboardingBeatModal = null; }
</script>

{#if m}
  <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
  <div class="rts-modal attack-preview-modal open" on:click={(e) => { if (m.closeOnBackdrop && e.currentTarget === e.target) close(); }}>
    <div class="rts-modal-box" role="dialog" aria-modal="true">
      <div class="rts-modal-header">
        <div class="rts-modal-title"><span class="rts-modal-title-text">{m.title}</span></div>
        <button class="btn btn-ghost btn-icon rts-modal-close" type="button" aria-label="Close" on:click={close}><Icon name="close" /></button>
      </div>
      <div class="rts-modal-body">
        <div class="attack-preview-panel">
          {#each copyLines as line}
            <p class="mission-copy">{line}</p>
          {/each}
          {#each m.stats || [] as stat}
            <div class="attack-preview-stat"><span>{stat.label}</span><strong>{stat.value}</strong></div>
          {/each}
          <button class="btn btn-primary btn-full" type="button" on:click={close}>{m.cta}</button>
        </div>
      </div>
    </div>
  </div>
{/if}
