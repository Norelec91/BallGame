<script>
  // Terminal chat screen — a conversation with a player-built external service, reached by Using a
  // terminal item from the ship hold. Reuses the chat markup (Map.svelte's planet chat / FactionChat).
  // External replies arrive by polling our own API (the game never calls out); the external service
  // posts them through the token-authenticated terminal web API.
  import { onMount, onDestroy, tick } from 'svelte';
  import { S, api, navigate, showTopAlert, errorMessage } from '../lib/app-core.js';
  import Icon from './ui/Icon.svelte';

  const POLL_MS = 1500;
  let loading = true;
  let term = null;            // { session_token, name }
  let messages = [];
  let lastId = 0;
  let chatText = '';
  let chatHistoryEl;
  let pollTimer = null;

  const chatTime = (m) => new Date(m.created_at * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  async function scrollChatToBottom() {
    await tick();
    if (chatHistoryEl) chatHistoryEl.scrollTop = chatHistoryEl.scrollHeight;
  }

  function ingest(rows) {
    let added = false;
    for (const m of rows || []) {
      if (messages.some((x) => x.id === m.id)) continue;   // de-dupe poll/echo overlap
      messages = [...messages, m];
      if (m.id > lastId) lastId = m.id;
      added = true;
    }
    if (added) scrollChatToBottom();
  }

  async function poll() {
    if (!term) return;
    try {
      const r = await api('GET', `/terminal/sessions/${term.session_token}/messages?after=${lastId}`);
      ingest(r.messages || []);
    } catch { /* transient; next tick retries */ }
  }

  onMount(async () => {
    term = S.terminal || null;
    if (!term) { loading = false; return; }
    try {
      const r = await api('GET', `/terminal/sessions/${term.session_token}/messages`);
      ingest(r.messages || []);
    } catch (e) {
      showTopAlert('err', errorMessage(e));
    } finally {
      loading = false;
    }
    pollTimer = setInterval(poll, POLL_MS);
  });

  onDestroy(() => { if (pollTimer) clearInterval(pollTimer); });

  async function sendChat() {
    const text = chatText.trim();
    if (!text || !term) return;
    try {
      const m = await api('POST', `/terminal/sessions/${term.session_token}/input`, { text });
      chatText = '';
      ingest([m]);   // poll de-dupes by id
    } catch (e) { showTopAlert('err', errorMessage(e)); }
  }

  function close() { navigate('ship'); }
</script>

{#if loading}
  <div class="section text-muted">CONNECTING…</div>
{:else if !term}
  <div class="section">
    <div class="row text-muted">No terminal connection. Use a terminal item from your ship hold to open one.</div>
    <button class="btn btn-primary btn-full" type="button" on:click={() => navigate('ship')}>Back to ship</button>
  </div>
{:else}
  <!-- Same layout as the planet/faction/DM chat: a full-screen .chat-screen overlay with a header
       (title + close), a scrollable .rts-modal-body history and a .rts-modal-compose composer. -->
  <div class="chat-screen open">
    <div class="rts-modal-box" role="dialog" aria-modal="true">
      <div class="rts-modal-header">
        <div class="rts-modal-title"><span class="rts-modal-title-text">TERMINAL: <span>{term.name}</span></span></div>
        <button class="btn btn-ghost btn-icon rts-modal-close" type="button" aria-label="Close" on:click={close}><Icon name="close" /></button>
      </div>
      <div class="rts-modal-body" bind:this={chatHistoryEl}>
        {#if !messages.length}<div class="empty-muted">NO MESSAGES</div>
        {:else}
          {#each messages as m (m.id)}
            {@const mine = m.direction === 'in'}
            <div class="dm-msg" class:dm-mine={mine}>
              <div class="dm-msg-meta">{mine ? 'YOU' : term.name} · {chatTime(m)}</div>
              <div class="dm-msg-text">{m.text}</div>
            </div>
          {/each}
        {/if}
      </div>
      <div class="rts-modal-compose">
        <input type="text" maxlength="500" placeholder="Message..." autocomplete="off"
          bind:value={chatText} on:focus={() => setTimeout(scrollChatToBottom, 300)} on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); sendChat(); } }}>
        <button class="btn btn-primary" type="button" on:click={sendChat}>SEND</button>
      </div>
    </div>
  </div>
{/if}
