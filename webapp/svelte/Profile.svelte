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
      <span>Faction</span>
    </div>
    <div class="profile-actions-inline">
      <button class="btn btn-primary btn-full" type="button" on:click={() => navigate('faction')}>
        Open faction panel
      </button>
    </div>
  </section>
</div>
