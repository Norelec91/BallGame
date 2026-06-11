import { S, api, errorMessage, el, esc, showTopAlert, saveAuth, register, main, PLAYER_COLORS } from './app-core.js';

// The color picker: an "Auto" chip (default id-rotation color) plus the twelve palette swatches,
// with the current selection highlighted. Empty data-color-index = Auto (null).
function colorPickerHtml(selected) {
  const swatches = PLAYER_COLORS.map((hex, i) => {
    const idx = i + 1;
    const sel = selected === idx ? ' selected' : '';
    return `<button type="button" class="player-color-swatch${sel}" data-color-index="${idx}" style="background:${hex}" aria-label="Color ${idx}"></button>`;
  }).join('');
  const autoSel = (selected == null) ? ' selected' : '';
  return `<div class="player-color-picker">`
    + `<button type="button" class="player-color-auto${autoSel}" data-color-index="">Auto</button>`
    + swatches
    + `</div>`;
}

// Screen: Manage Profile
register('profile', async () => {
  const username = esc(S.player?.username || 'Player');

  main().innerHTML = `
    <div class="profile-screen">
      <section class="section profile-section">
        <div class="card-title profile-card-title">
          <span>Manage profile</span>
        </div>

        <div class="profile-account-block">
          <div class="row profile-account-row">
            <span class="label">Username</span>
            <span class="value profile-name">${username}</span>
          </div>
        </div>

        <div class="form-group profile-form-group">
          <label for="profile-new-pw">New password</label>
          <input type="password" id="profile-new-pw" autocomplete="new-password" placeholder="Leave empty to keep current password" maxlength="1024">
        </div>

        <div class="form-group profile-form-group">
          <label for="profile-confirm-pw">Confirm password</label>
          <input type="password" id="profile-confirm-pw" autocomplete="new-password" placeholder="Repeat new password" maxlength="1024">
        </div>

        <div class="form-group profile-form-group">
          <label>Player color</label>
          ${colorPickerHtml(S.player?.color_index ?? null)}
        </div>

        <div class="profile-actions-inline">
          <button class="btn btn-primary btn-full" id="profile-save">
            <svg class="rts-icon" aria-hidden="true"><use href="#rts-ok"></use></svg>
            Save changes
          </button>
        </div>
      </section>
    </div>
  `;

  // Color picker: a click only moves the highlight and updates the pending selection; nothing is
  // saved until "Save changes" (so the color is committed together with the password form). The
  // saved baseline starts at the player's current color, so an unchanged color is not re-sent.
  let savedColorIndex = S.player?.color_index ?? null;
  let pendingColorIndex = savedColorIndex;
  const picker = main().querySelector('.player-color-picker');
  picker?.querySelectorAll('[data-color-index]').forEach(btn => {
    btn.addEventListener('click', () => {
      const raw = btn.getAttribute('data-color-index');
      pendingColorIndex = raw === '' ? null : Number(raw);
      picker.querySelectorAll('[data-color-index]').forEach(b => b.classList.remove('selected'));
      btn.classList.add('selected');
    });
  });

  el('profile-save').addEventListener('click', async () => {
    const newPw      = el('profile-new-pw').value;
    const confirmPw  = el('profile-confirm-pw').value;

    if (newPw && newPw !== confirmPw) {
      showTopAlert('err', 'Passwords do not match.');
      return;
    }

    const body = {};
    if (newPw) body.new_password = newPw;
    if (pendingColorIndex !== savedColorIndex) body.color_index = pendingColorIndex;

    if (!Object.keys(body).length) {
      showTopAlert('err', 'Nothing to update.');
      return;
    }

    el('profile-save').disabled = true;
    try {
      const updated = await api('PUT', '/auth/profile', body);
      saveAuth(updated, S.token);
      savedColorIndex = updated.color_index ?? null;
      showTopAlert('ok', 'Profile updated successfully.');
      el('profile-new-pw').value = '';
      el('profile-confirm-pw').value = '';
    } catch (e) {
      showTopAlert('err', errorMessage(e));
    } finally {
      el('profile-save').disabled = false;
    }
  });
});
