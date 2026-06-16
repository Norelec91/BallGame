<script>
  // Top alert host (mounted into #top-alert). Renders S.topAlert, set by app-core's showTopAlert; the
  // swipe-to-dismiss and the fade in/out (previously imperative in showTopAlert) live here. #top-alert
  // stays pointer-events:none; the alert itself opts back in so it can be swiped.
  import { fly } from 'svelte/transition';
  import { sStore } from './store.js';
  import { clearTopAlert } from '../lib/app-core.js';
  import Alert from './ui/Alert.svelte';

  const topAlert = sStore('topAlert');

  let dx = 0, startX = null, startY = null, swiping = false;
  function start(e) { startX = e.touches[0].clientX; startY = e.touches[0].clientY; dx = 0; swiping = false; }
  function move(e) {
    if (startX === null) return;
    const mx = e.touches[0].clientX - startX, my = e.touches[0].clientY - startY;
    if (!swiping && Math.abs(my) > Math.abs(mx)) { startX = null; return; }   // vertical scroll, ignore
    swiping = true;
    dx = mx;
  }
  function end() {
    if (startX === null) { dx = 0; return; }
    if (Math.abs(dx) > 72) { clearTopAlert(); }
    dx = 0; startX = null; swiping = false;
  }
</script>

{#if $topAlert}
  {#key $topAlert.key}
    <div class="top-alert-wrap" style="pointer-events:auto;touch-action:pan-y;transform:translateX({dx}px);opacity:{Math.max(0, 1 - Math.abs(dx) / 160)};{swiping ? '' : 'transition:transform .2s,opacity .2s;'}"
      in:fly={{ y: -8, duration: 200 }} out:fly={{ y: -8, duration: 350 }}
      on:touchstart|passive={start} on:touchmove|passive={move} on:touchend|passive={end}>
      <Alert type={$topAlert.type} msg={$topAlert.msg} />
    </div>
  {/key}
{/if}
