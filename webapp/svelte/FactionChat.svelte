<script>
  // Faction chat screen — the members-only group chat on its own view (reached from the faction panel).
  // Reuses the chat markup pattern from Map.svelte's planet chat.
  import { onMount, onDestroy, tick } from 'svelte';
  import { S, api, navigate, onSSEEvent, showTopAlert, errorMessage } from '../lib/app-core.js';
  import Icon from './ui/Icon.svelte';

  let loading = true;
  let faction = null;
  let messages = [];
  let chatText = '';
  let chatHistoryEl;

  const chatTime = (m) => new Date(m.created_at * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  async function scrollChatToBottom() {
    await tick();
    if (chatHistoryEl) chatHistoryEl.scrollTop = chatHistoryEl.scrollHeight;
  }

  function appendMsg(m) {
    if (!m || messages.some((x) => x.id === m.id)) return;   // de-dupe SSE echo
    messages = [...messages, m];
    scrollChatToBottom();
  }

  onMount(async () => {
    try {
      const panel = await api('GET', '/factions/mine');
      faction = panel?.faction || null;
      if (!faction) { loading = false; return; }
      const res = await api('GET', `/factions/${faction.id}/chat`);
      messages = res.messages || [];
      scrollChatToBottom();
    } catch (e) {
      showTopAlert('err', errorMessage(e));
    } finally {
      loading = false;
    }
  });

  const off = onSSEEvent('faction_chat', (m) => { if (faction && m && m.faction_id === faction.id) appendMsg(m); });
  onDestroy(() => off && off());

  async function sendChat() {
    const text = chatText.trim();
    if (!text || !faction) return;
    try {
      const m = await api('POST', `/factions/${faction.id}/chat`, { text });
      chatText = '';
      appendMsg(m);   // SSE echo de-duped by id
    } catch (e) { showTopAlert('err', errorMessage(e)); }
  }
</script>

{#if loading}
  <div class="section text-muted">LOADING CHAT…</div>
{:else if !faction}
  <div class="section">
    <div class="row text-muted">You are not in a faction.</div>
    <button class="btn btn-primary btn-full" type="button" on:click={() => navigate('faction')}>Open faction panel</button>
  </div>
{:else}
  <!-- Same layout as the DM / planet chat (Map.svelte): a full-screen .chat-screen overlay with a
       header (title + close), a scrollable .rts-modal-body history and a .rts-modal-compose composer.
       Close returns to the faction panel. -->
  <div class="chat-screen open">
    <div class="rts-modal-box" role="dialog" aria-modal="true">
      <div class="rts-modal-header">
        <div class="rts-modal-title"><span class="rts-modal-title-text">FACTION: <span>{faction.name} [{faction.tag}]</span></span></div>
        <button class="btn btn-ghost btn-icon rts-modal-close" type="button" aria-label="Close" on:click={() => navigate('faction')}><Icon name="close" /></button>
      </div>
      <div class="rts-modal-body" bind:this={chatHistoryEl}>
        {#if !messages.length}<div class="empty-muted">NO MESSAGES</div>
        {:else}
          {#each messages as m (m.id)}
            {@const mine = m.sender_id === S.player?.id}
            <div class="dm-msg" class:dm-mine={mine}>
              <div class="dm-msg-meta">{mine ? 'YOU' : (m.sender_username || '?')} · {chatTime(m)}</div>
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
