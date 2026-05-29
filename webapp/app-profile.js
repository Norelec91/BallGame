import { S, api, el, alert_, saveAuth, register, main } from './app-core.js';

// Screen: Manage Profile
register('profile', async () => {
  main().innerHTML = `
    <div class="section">
      <div class="card-title" style="margin-bottom:12px">Manage profile</div>
      <div id="profile-alert"></div>
      <div class="form-group">
        <label>New email</label>
        <input type="email" id="profile-email" autocomplete="email">
      </div>
      <div class="form-group">
        <label>New password <span style="color:var(--text-muted);font-size:0.85em">(leave blank to keep)</span></label>
        <input type="password" id="profile-new-pw" autocomplete="new-password">
      </div>
      <div class="form-group">
        <label>Confirm new password</label>
        <input type="password" id="profile-confirm-pw" autocomplete="new-password">
      </div>
      ${S.player?.is_owner ? `
      <div class="form-group">
        <label style="display:flex;align-items:center;gap:10px;cursor:pointer">
          <input type="checkbox" id="debug-mode-toggle" ${S.player?.debug_mode ? 'checked' : ''}>
          <span>Debug mode</span>
        </label>
      </div>` : ''}
      <button class="btn btn-primary btn-full" id="profile-save">Save changes</button>
    </div>
  `;

  el('profile-email').value = S.player?.email || '';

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
      alertEl.innerHTML = alert_('err', e.message);
    } finally {
      el('profile-save').disabled = false;
    }
  });
});
