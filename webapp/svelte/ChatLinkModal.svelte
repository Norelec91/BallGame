<script>
  // Chat-link confirmation modal: a Telegram user or an IRC nick asked, from the chat ("/link <username>"),
  // to link to this account (TheConquister37 is taken from the chats). Driven by the live
  // 'chat_link_request' SSE event, plus the requests still pending when the player logs in. Requests
  // queue and are shown one at a time; Profile lists them too. Always mounted via ModalsHost.
  import { onDestroy } from 'svelte';
  import { S, api, onSSEEvent, showTopAlert, errorMessage, saveAuth } from '../lib/app-core.js';
  import { sStore } from './store.js';
  import Icon from './ui/Icon.svelte';

  const player = sStore('player');
  let queue = [];
  let busy = false;
  let loadedFor = null;
  $: current = queue[0] || null;

  function add(reqs) {
    const fresh = reqs.filter((r) => r && r.id && !queue.some((q) => q.id === r.id));
    if (fresh.length) queue = [...queue, ...fresh];
  }
  // Requests made while the player was away: fetched once per logged-in player.
  $: if ($player?.id && loadedFor !== $player.id) {
    loadedFor = $player.id;
    api('GET', '/auth/chat-links').then((l) => add(l.pending || [])).catch(() => {});
  }
  const off = onSSEEvent('chat_link_request', (req) => add([req]));
  onDestroy(() => off && off());

  async function answer(verb) {
    if (!current || busy) return;
    const req = current;
    busy = true;
    try {
      await api('POST', `/auth/chat-links/requests/${req.id}/${verb}`);
      if (verb === 'confirm') {
        saveAuth(await api('GET', '/auth/me'), S.token);
        showTopAlert('ok', `${req.kind_label} ${req.handle} linked.`);
      }
    } catch (e) {
      showTopAlert('err', errorMessage(e));   // expired or already handled: drop it anyway
    } finally {
      queue = queue.filter((q) => q.id !== req.id);
      busy = false;
    }
  }
</script>

{#if current}
  <div class="rts-modal open">
    <div class="rts-modal-box">
      <div class="rts-modal-header">
        <div class="rts-modal-title">Link {current.kind_label}</div>
      </div>
      <div class="rts-modal-body">
        <p>{current.kind_label} <strong>{current.handle}</strong> asked to link to your account, to take
          TheConquister37 from the chat.</p>
        <p class="text-muted">Was it you? Only confirm if it was.</p>
      </div>
      <div class="rts-modal-compose">
        <button class="btn btn-ghost" type="button" disabled={busy} on:click={() => answer('decline')}>
          <Icon name="close" /> No
        </button>
        <button class="btn btn-primary" type="button" disabled={busy} on:click={() => answer('confirm')}>
          <Icon name="ok" /> Yes, link it
        </button>
      </div>
    </div>
  </div>
{/if}
