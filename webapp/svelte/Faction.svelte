<script>
  // Faction control panel — create/join (accept invites), member roster, members-only chat, and the
  // leader controls (invite happens from a player's profile; here: transfer leadership, kick, disband,
  // and leave for members). Reuses the chat markup pattern from Map.svelte's planet chat.
  import { onMount } from 'svelte';
  import { S, api, navigate, showTopAlert, errorMessage, loadShip } from '../lib/app-core.js';

  let loading = true;
  let panel = null;          // { faction, members, is_leader, invites }
  let createName = '';
  let createTag = '';
  let busy = false;
  let transferTarget = '';   // selected member id for leadership transfer

  $: faction = panel?.faction || null;
  $: members = panel?.members || [];
  $: isLeader = !!panel?.is_leader;
  $: canManage = !!panel?.can_manage;   // the leader, or the deputy of an NPC-led faction
  $: invites = panel?.invites || [];

  async function loadPanel() {
    panel = await api('GET', '/factions/mine');
  }

  onMount(async () => {
    try {
      await loadPanel();
    } catch (e) {
      showTopAlert('err', errorMessage(e));
    } finally {
      loading = false;
    }
  });

  // After any membership change, reload the panel and refresh the ship so the map faction tag updates.
  async function applyPanel(updated) {
    panel = updated;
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
  <!-- In a faction: header, roster, chat and controls. #faction-command scopes the player-name link
       style (style.css), the same way #planet-command / #ship-command do for those panels. -->
  <div id="faction-command" class="section">
    <div class="card-title">{faction.name} <span class="text-muted">[{faction.tag}]</span></div>
    <div class="row"><span class="label">Members</span><span class="value">{members.length}</span></div>
    {#each members as m (m.id)}
      <div class="row">
        <span class="label">
          <button class="btn btn-ghost owner-profile-btn planet-owner-name-link" class:text-self={m.id === S.player?.id} type="button" on:click={() => openMember(m)}>{m.username}</button>
          {#if m.is_leader}<span class="text-muted">· leader</span>{/if}
          {#if m.is_deputy}<span class="text-muted">· deputy</span>{/if}
        </span>
        {#if canManage && !m.is_leader && m.id > 0 && m.id !== S.player?.id}
          <span class="value"><button class="btn btn-danger btn-sm" type="button" disabled={busy} on:click={() => kick(m.id, m.username)}>Kick</button></span>
        {/if}
      </div>
    {/each}
  </div>

  <div class="section">
    <div class="card-title">Faction chat</div>
    <button class="btn btn-primary btn-full" type="button" on:click={() => navigate('faction-chat')}>Open faction chat</button>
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
