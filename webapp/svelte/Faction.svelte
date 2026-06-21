<script>
  // Faction control panel — create/join (accept invites), member roster, members-only chat, and the
  // leader controls (invite happens from a player's profile; here: transfer leadership, kick, disband,
  // and leave for members). Reuses the chat markup pattern from Map.svelte's planet chat.
  import { onMount, onDestroy, tick } from 'svelte';
  import { S, api, navigate, onSSEEvent, showTopAlert, errorMessage, loadShip } from '../lib/app-core.js';

  let loading = true;
  let panel = null;          // { faction, members, is_leader, invites }
  let createName = '';
  let createTag = '';
  let busy = false;

  // chat
  let messages = [];
  let chatText = '';
  let chatLoading = false;
  let chatHistoryEl;
  let transferTarget = '';   // selected member id for leadership transfer

  $: faction = panel?.faction || null;
  $: members = panel?.members || [];
  $: isLeader = !!panel?.is_leader;
  $: invites = panel?.invites || [];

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

  async function loadPanel() {
    panel = await api('GET', '/factions/mine');
  }

  async function loadChat() {
    if (!faction) return;
    chatLoading = true;
    try {
      const res = await api('GET', `/factions/${faction.id}/chat`);
      messages = res.messages || [];
      scrollChatToBottom();
    } catch (e) {
      showTopAlert('err', errorMessage(e));
    } finally {
      chatLoading = false;
    }
  }

  onMount(async () => {
    try {
      await loadPanel();
      if (faction) await loadChat();
    } catch (e) {
      showTopAlert('err', errorMessage(e));
    } finally {
      loading = false;
    }
  });

  const off = onSSEEvent('faction_chat', (m) => { if (faction && m && m.faction_id === faction.id) appendMsg(m); });
  onDestroy(() => off && off());

  // After any membership change, reload the panel + chat and refresh the ship so the map faction tag updates.
  async function applyPanel(updated) {
    panel = updated;
    if (faction) await loadChat(); else messages = [];
    loadShip().catch(() => {});
  }

  async function createFaction() {
    if (busy) return;
    busy = true;
    try {
      const updated = await api('POST', '/factions/', { name: createName.trim(), tag: createTag.trim() });
      createName = ''; createTag = '';
      await applyPanel(updated);
      showTopAlert('ok', 'Faction created.');
    } catch (e) { showTopAlert('err', errorMessage(e)); }
    finally { busy = false; }
  }

  async function acceptInvite(id) {
    busy = true;
    try { await applyPanel(await api('POST', `/factions/invites/${id}/accept`)); showTopAlert('ok', 'Joined faction.'); }
    catch (e) { showTopAlert('err', errorMessage(e)); await loadPanel().catch(() => {}); }
    finally { busy = false; }
  }

  async function declineInvite(id) {
    busy = true;
    try { await api('POST', `/factions/invites/${id}/decline`); await loadPanel(); }
    catch (e) { showTopAlert('err', errorMessage(e)); }
    finally { busy = false; }
  }

  async function sendChat() {
    const text = chatText.trim();
    if (!text || !faction) return;
    try {
      const m = await api('POST', `/factions/${faction.id}/chat`, { text });
      chatText = '';
      appendMsg(m);   // SSE echo de-duped by id
    } catch (e) { showTopAlert('err', errorMessage(e)); }
  }

  async function transfer() {
    if (!transferTarget || busy) return;
    busy = true;
    try {
      await applyPanel(await api('POST', `/factions/${faction.id}/transfer`, { player_id: Number(transferTarget) }));
      transferTarget = '';
      showTopAlert('ok', 'Leadership transferred.');
    } catch (e) { showTopAlert('err', errorMessage(e)); }
    finally { busy = false; }
  }

  async function kick(memberId, username) {
    if (busy || !window.confirm(`Remove ${username} from the faction?`)) return;
    busy = true;
    try { await applyPanel(await api('POST', `/factions/${faction.id}/kick`, { player_id: memberId })); }
    catch (e) { showTopAlert('err', errorMessage(e)); }
    finally { busy = false; }
  }

  async function leave() {
    if (busy || !window.confirm('Leave this faction?')) return;
    busy = true;
    try { await applyPanel(await api('POST', `/factions/${faction.id}/leave`)); showTopAlert('ok', 'You left the faction.'); }
    catch (e) { showTopAlert('err', errorMessage(e)); }
    finally { busy = false; }
  }

  async function disband() {
    if (busy || !window.confirm('Disband this faction for everyone? This cannot be undone.')) return;
    busy = true;
    try { await api('DELETE', `/factions/${faction.id}`); await applyPanel(await api('GET', '/factions/mine')); showTopAlert('ok', 'Faction disbanded.'); }
    catch (e) { showTopAlert('err', errorMessage(e)); }
    finally { busy = false; }
  }

  function openMember(m) {
    navigate('player-profile', { player_id: m.id, username: m.username, returnTo: 'faction' });
  }
</script>

{#if loading}
  <div class="section text-muted">LOADING FACTION…</div>
{:else if !faction}
  <!-- Unaffiliated: create a faction, or accept/decline pending invites. -->
  <div class="section">
    <div class="card-title">Create a faction</div>
    <div class="form-group">
      <label for="faction-name">Faction name</label>
      <input id="faction-name" type="text" maxlength="32" autocomplete="off" placeholder="Faction name"
        bind:value={createName}>
    </div>
    <div class="form-group">
      <label for="faction-tag">Tag (max 5 chars)</label>
      <input id="faction-tag" type="text" maxlength="5" autocomplete="off" placeholder="e.g. VOID"
        bind:value={createTag}>
    </div>
    <button class="btn btn-primary btn-full" type="button" disabled={busy || !createName.trim() || !createTag.trim()}
      on:click={createFaction}>Create faction</button>
  </div>

  <div class="section">
    <div class="card-title">Invitations</div>
    {#if invites.length}
      {#each invites as inv (inv.id)}
        <div class="row">
          <span class="label">{inv.faction_name} [{inv.faction_tag}] — from {inv.inviter_username}</span>
          <span class="value">
            <button class="btn btn-primary btn-sm" type="button" disabled={busy} on:click={() => acceptInvite(inv.id)}>Accept</button>
            <button class="btn btn-ghost btn-sm" type="button" disabled={busy} on:click={() => declineInvite(inv.id)}>Decline</button>
          </span>
        </div>
      {/each}
    {:else}
      <div class="row text-muted">No pending invitations</div>
    {/if}
  </div>
{:else}
  <!-- In a faction: header, roster, chat and controls. -->
  <div class="section">
    <div class="card-title">{faction.name} <span class="text-muted">[{faction.tag}]</span></div>
    <div class="row"><span class="label">Members</span><span class="value">{members.length}</span></div>
    {#each members as m (m.id)}
      <div class="row">
        <span class="label">
          <button class="btn btn-ghost btn-sm" type="button" on:click={() => openMember(m)}>{m.username}</button>
          {#if m.is_leader}<span class="text-muted">· leader</span>{/if}
        </span>
        {#if isLeader && !m.is_leader}
          <span class="value"><button class="btn btn-danger btn-sm" type="button" disabled={busy} on:click={() => kick(m.id, m.username)}>Kick</button></span>
        {/if}
      </div>
    {/each}
  </div>

  <div class="section">
    <div class="card-title">Faction chat</div>
    <div class="chat-history" bind:this={chatHistoryEl} style="max-height:240px;overflow-y:auto">
      {#if chatLoading}<div class="empty-muted">LOADING…</div>
      {:else if !messages.length}<div class="empty-muted">NO MESSAGES</div>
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
        bind:value={chatText} on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); sendChat(); } }}>
      <button class="btn btn-primary" type="button" on:click={sendChat}>SEND</button>
    </div>
  </div>

  <div class="section">
    <div class="card-title">Controls</div>
    {#if isLeader}
      <div class="form-group">
        <label for="faction-transfer">Transfer leadership</label>
        <div style="display:flex;gap:6px">
          <select id="faction-transfer" bind:value={transferTarget} style="flex:1;min-width:0">
            <option value="">— choose a member —</option>
            {#each members.filter((m) => !m.is_leader) as m (m.id)}<option value={m.id}>{m.username}</option>{/each}
          </select>
          <button class="btn btn-primary" type="button" disabled={busy || !transferTarget} on:click={transfer}>Transfer</button>
        </div>
      </div>
      <button class="btn btn-danger btn-full" type="button" disabled={busy} on:click={disband}>Disband faction</button>
    {:else}
      <button class="btn btn-danger btn-full" type="button" disabled={busy} on:click={leave}>Leave faction</button>
    {/if}
  </div>
{/if}
