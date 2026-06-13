<script>
  // Declarative replacement for costOnly()/costOrLoad(): a "(N <swatch>)" cost chip. When `have` is
  // given and below `n`, shows the LOAD-deficit variant instead.
  import { fmtNumber } from '../../lib/app-core.js';
  import BallSwatch from './BallSwatch.svelte';
  export let n;
  export let have = null;
  export let color = 'red';
  $: deficit = have !== null && have !== undefined && (have ?? 0) < n;
</script>

{#if deficit}
  <span class="action-cost cost-load">(LOAD {fmtNumber(n - (have ?? 0))} <BallSwatch color={color} cls="cost-ball" />)</span>
{:else}
  <span class="action-cost">({fmtNumber(n)} <BallSwatch color={color} cls="cost-ball" />)</span>
{/if}
