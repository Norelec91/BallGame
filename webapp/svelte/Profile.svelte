<script>
  // Manage Profile screen — ported from app-profile.js. Username (read-only), password change, and
  // the player color picker. Color/password are committed together by Save (nothing saves on a swatch
  // click). Reuses the auth helpers from app-core (external).
  import { S, api, errorMessage, showTopAlert, saveAuth, navigate, PLAYER_COLORS } from '../lib/app-core.js';
  import { sStore } from './store.js';

  // Track the global player so the display reflects any reassignment (e.g. saveAuth after a profile save).
  const player = sStore('player');
  $: username = $player?.username || 'Player';
  let newPw = '';
  let confirmPw = '';
  const savedColorIndex = S.player?.color_index ?? null;
  let pendingColorIndex = savedColorIndex;   // '' / null = Auto (id-rotation color)
  let saving = false;

  // TheConquister37 is taken from the chats: link this account to Telegram / IRC with a short-lived code.
  let link = null;
  let linking = false;
  async function makeLinkCode() {
    linking = true;
    try { link = await api('POST', '/auth/chat-link'); }
    catch (e) { showTopAlert('err', errorMessage(e)); }
    finally { linking = false; }
  }
  async function refreshLinks() {
    try { saveAuth(await api('GET', '/auth/me'), S.token); showTopAlert('ok', 'Links refreshed.'); }
    catch (e) { showTopAlert('err', errorMessage(e)); }
  }
  $: tgLink = link?.telegram_bot ? `https://t.me/${link.telegram_bot}?start=${link.code}` : null;
  $: linkExpires = link ? new Date(link.expires_at * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';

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
      TheConquister37 is taken from the chats: write <b>{link?.trigger || 'We @TheConquister37'}</b> in the
      Telegram group or the IRC channel. Link your chat accounts first.
    </p>
    <div class="profile-account-block">
      <div class="row profile-account-row">
        <span class="label">Telegram</span>
        <span class="value">{$player?.telegram_user_id ? ($player.telegram_username ? '@' + $player.telegram_username : 'linked') : 'not linked'}</span>
      </div>
      <div class="row profile-account-row">
        <span class="label">IRC</span>
        <span class="value">{$player?.irc_nick || 'not linked'}</span>
      </div>
    </div>
    {#if link}
      <div class="profile-chat-help">
        <div>Code (valid until {linkExpires}): <code class="profile-link-code">{link.code}</code></div>
        {#if tgLink}
          <div>Telegram: <a href={tgLink} target="_blank" rel="noopener">open the bot and press Start</a>, or send it <code>/link {link.code}</code> privately.</div>
        {:else}
          <div>Telegram: send the bot <code>/link {link.code}</code> in a private chat.</div>
        {/if}
        {#if link.irc_nick}
          <div>IRC ({link.irc_server}): identify with NickServ, then <code>/msg {link.irc_nick} !link {link.code}</code></div>
        {/if}
      </div>
    {/if}
    <div class="profile-actions-inline">
      <button class="btn btn-primary btn-full" type="button" on:click={makeLinkCode} disabled={linking}>
        {link ? 'New link code' : 'Link Telegram / IRC'}
      </button>
      {#if link}
        <button class="btn btn-ghost btn-full" type="button" on:click={refreshLinks}>I linked it — refresh</button>
      {/if}
    </div>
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
