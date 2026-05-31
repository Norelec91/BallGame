import { S, api, errorMessage, el, esc, alert_, saveAuth, register, main } from './app-core.js';

// Screen: Manage Profile
register('profile', async () => {
  const username = esc(S.player?.username || 'Commander');
  const email = S.player?.email || '';
  const ownerBadge = S.player?.is_owner ? '<span class="chip chip-warn">Owner tools</span>' : '<span class="chip chip-accent">Account</span>';

  main().innerHTML = `
    <div class="profile-screen">
      <section class="section profile-section">
        <div class="card-title profile-card-title">
          <span>Manage profile</span>
          ${ownerBadge}
        </div>

        <div class="profile-account-block">
          <div class="row profile-account-row">
            <span class="label">Commander</span>
            <span class="value profile-name">${username}</span>
          </div>
          <div class="row profile-account-row">
            <span class="label">Account</span>
            <span class="value text-muted">Login credentials</span>
          </div>
        </div>

        <div id="profile-alert" class="profile-alert-slot"></div>

        <div class="form-group profile-form-group">
          <label for="profile-email">Email</label>
          <input type="email" id="profile-email" autocomplete="email" placeholder="pilot@example.com">
        </div>

        <div class="form-group profile-form-group">
          <label for="profile-new-pw">New password</label>
          <input type="password" id="profile-new-pw" autocomplete="new-password" placeholder="Leave empty to keep current password">
        </div>

        <div class="form-group profile-form-group">
          <label for="profile-confirm-pw">Confirm password</label>
          <input type="password" id="profile-confirm-pw" autocomplete="new-password" placeholder="Repeat new password">
        </div>

        ${S.player?.is_owner ? `
        <label class="profile-debug-row" for="debug-mode-toggle">
          <span class="profile-debug-copy">
            <span class="label">Debug mode</span>
            <span class="value text-muted">Owner diagnostics</span>
          </span>
          <span class="profile-switch">
            <input type="checkbox" id="debug-mode-toggle" ${S.player?.debug_mode ? 'checked' : ''}>
            <span class="profile-switch-track" aria-hidden="true"></span>
          </span>
        </label>` : ''}
      </section>

      <section class="section section-compact profile-action-section">
        <button class="btn btn-primary btn-full" id="profile-save">
          <svg class="rts-icon" aria-hidden="true"><use href="#rts-ok"></use></svg>
          Save changes
        </button>
      </section>
    </div>
  `;

  el('profile-email').value = email;

  el('profile-save').addEventListener('click', async () => {
    const email      = el('profile-email').value.trim();
    const newPw      = el('profile-new-pw').value;
    const confirmPw  = el('profile-confirm-pw').value;
    const alertEl    = el('profile-alert');
    alertEl.innerHTML = '';

    if (newPw && newPw !== confirmPw) {
      alertEl.innerHTML = alert_('err', 'Passwords do not match.');
      return;
    }

    const body = {};
    if (email && email !== (S.player?.email || '')) body.new_email = email;
    if (newPw) body.new_password = newPw;
    if (S.player?.is_owner) body.debug_mode = el('debug-mode-toggle').checked;

    if (!Object.keys(body).length) {
      alertEl.innerHTML = alert_('err', 'Nothing to update.');
      return;
    }

    el('profile-save').disabled = true;
    try {
      const updated = await api('PUT', '/auth/profile', body);
      saveAuth(updated, S.token);
      alertEl.innerHTML = alert_('ok', 'Profile updated successfully.');
      el('profile-new-pw').value = '';
      el('profile-confirm-pw').value = '';
      el('profile-email').value = updated.email || '';
    } catch (e) {
      alertEl.innerHTML = alert_('err', errorMessage(e));
    } finally {
      el('profile-save').disabled = false;
    }
  });
});
