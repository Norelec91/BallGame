<script>
  // Manage Profile screen — ported from app-profile.js. Username (read-only), password change, and
  // the player color picker. Color/password are committed together by Save (nothing saves on a swatch
  // click). Reuses the auth helpers from app-core (external).
  import { onMount, onDestroy } from 'svelte';
  import { S, api, errorMessage, showTopAlert, saveAuth, navigate, onSSEEvent, PLAYER_COLORS } from '../lib/app-core.js';
  import { sStore } from './store.js';

  // Track the global player so the display reflects any reassignment (e.g. saveAuth after a profile save).
  const player = sStore('player');
  $: username = $player?.username || 'Player';
  let newPw = '';
  let confirmPw = '';
  const savedColorIndex = S.player?.color_index ?? null;
  let pendingColorIndex = savedColorIndex;   // '' / null = Auto (id-rotation color)
  let saving = false;

  // TheConquister37 is taken from the chats. A chat account asks to link with "/link <username>" there;
  // the request is confirmed here or in the pop-up (ChatLinkModal), and a link can be removed.
  let links = null;
  let linkBusy = false;
  async function loadLinks() {
    try { links = await api('GET', '/auth/chat-links'); } catch (e) { /* the section just stays empty */ }
  }
  async function linkAction(method, path, okText) {
    linkBusy = true;
    try {
      links = await api(method, path);
      saveAuth(await api('GET', '/auth/me'), S.token);
      if (okText) showTopAlert('ok', okText);
    } catch (e) { showTopAlert('err', errorMessage(e)); }
    finally { linkBusy = false; }
  }
  const unlinkChat = (kind, label) => linkAction('DELETE', `/auth/chat-links/${kind}`, `${label} unlinked.`);
  const confirmLink = (r) => linkAction('POST', `/auth/chat-links/requests/${r.id}/confirm`, `${r.kind_label} ${r.handle} linked.`);
  const declineLink = (r) => linkAction('POST', `/auth/chat-links/requests/${r.id}/decline`, null);
  onMount(loadLinks);
  const offLinkReq = onSSEEvent('chat_link_request', loadLinks);
  onDestroy(() => offLinkReq && offLinkReq());

  async function save() {
    if (newPw && newPw !== confirmPw) { showTopAlert('err', 'Passwords do not match.'); return; }
    const body = {};
    if (newPw) body.new_password = newPw;
    if (pendingColorIndex !== savedColorIndex) body.color_index = pendingColorIndex;
    if (!Object.keys(body).length) { showTopAlert('err', 'Nothing to update.'); return; }

    saving = true;
    try {
      const updated = await api('PUT', '/auth/profile', body);
      saveAuth(updated, S.token);
      // savedColorIndex stays the committed baseline; not reassigned reactively (matches vanilla).
      showTopAlert('ok', 'Profile updated successfully.');
      newPw = '';
      confirmPw = '';
    } catch (e) {
      showTopAlert('err', errorMessage(e));
    } finally {
      saving = false;
    }
  }
</script>

<div class="profile-screen">
  <section class="section profile-section">
    <div class="card-title profile-card-title">
      <span>Manage profile</span>
    </div>

    <div class="profile-account-block">
      <div class="row profile-account-row">
        <span class="label">Username</span>
        <span class="value profile-name">{username}</span>
      </div>
    </div>

    <div class="form-group profile-form-group">
      <label for="profile-new-pw">New password</label>
      <input type="password" id="profile-new-pw" bind:value={newPw} autocomplete="new-password"
        placeholder="Leave empty to keep current password" maxlength="1024">
    </div>

    <div class="form-group profile-form-group">
      <label for="profile-confirm-pw">Confirm password</label>
      <input type="password" id="profile-confirm-pw" bind:value={confirmPw} autocomplete="new-password"
        placeholder="Repeat new password" maxlength="1024">
    </div>

    <div class="form-group profile-form-group">
      <!-- svelte-ignore a11y_label_has_associated_control -->
      <label>Player color</label>
      <div class="player-color-picker">
        <button type="button" class="player-color-auto" class:selected={pendingColorIndex == null}
          on:click={() => (pendingColorIndex = null)}>Auto</button>
        {#each PLAYER_COLORS as hex, i}
          {@const idx = i + 1}
          <button type="button" class="player-color-swatch" class:selected={pendingColorIndex === idx}
            data-color-index={idx} style="background:{hex}" aria-label="Color {idx}"
            on:click={() => (pendingColorIndex = idx)}></button>
        {/each}
      </div>
    </div>

    <div class="profile-actions-inline">
      <button class="btn btn-primary btn-full" on:click={save} disabled={saving}>
        <svg class="rts-icon" aria-hidden="true"><use href="#rts-ok"></use></svg>
        Save changes
      </button>
    </div>
  </section>

  <section class="section profile-section">
    <div class="card-title profile-card-title">
      <span>Chat · TheConquister37</span>
    </div>
    <p class="profile-chat-help">
      TheConquister37 is taken from the chats: write <b>{links?.trigger || 'We @TheConquister37'}</b> in the
      Telegram group or the IRC channel. To link a chat account, write there
      <code>/link {username}</code> (Telegram, to NorelecBot) or <code>/msg NorelecBot !link {username}</code>
      (IRC, identified with NickServ), then confirm here.
    </p>
    <div class="profile-account-block">
      <div class="row profile-account-row">
        <span class="label">Telegram</span>
        <span class="value">{links?.telegram || 'not linked'}
          {#if links?.telegram}<button class="btn btn-ghost btn-sm" type="button" disabled={linkBusy} on:click={() => unlinkChat('telegram', 'Telegram')}>Unlink</button>{/if}
        </span>
      </div>
      <div class="row profile-account-row">
        <span class="label">IRC</span>
        <span class="value">{links?.irc || 'not linked'}
          {#if links?.irc}<button class="btn btn-ghost btn-sm" type="button" disabled={linkBusy} on:click={() => unlinkChat('irc', 'IRC')}>Unlink</button>{/if}
        </span>
      </div>
    </div>
    {#each links?.pending || [] as r (r.id)}
      <div class="profile-chat-help">
        <div>{r.kind_label} <b>{r.handle}</b> asked to link to your account.</div>
        <div class="profile-actions-inline">
          <button class="btn btn-ghost" type="button" disabled={linkBusy} on:click={() => declineLink(r)}>Decline</button>
          <button class="btn btn-primary" type="button" disabled={linkBusy} on:click={() => confirmLink(r)}>Confirm</button>
        </div>
      </div>
    {/each}
  </section>

  <section class="section profile-section">
    <div class="card-title profile-card-title">
      <span>Faction</span>
    </div>
    <div class="profile-actions-inline">
      <button class="btn btn-primary btn-full" type="button" on:click={() => navigate('faction')}>
        Open faction panel
      </button>
    </div>
  </section>
</div>
