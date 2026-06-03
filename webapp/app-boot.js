import {
  S, el, main, register, navigate, api, errorMessage, saveAuth, afterLogin, logout,
  updateAccountMenu, toggleAccountMenu, closeAccountMenu, openNotifDrawer,
  closeNotifDrawer, markAllRead, confirmTransfer, closeTransfer, openTransfer,
  closeMissionDrawer, updateMissionButton, runMissionAction, playUiSound, updateSoundButton, updateMusicButton, toggleSound, toggleMusic,
  alert_, showTopAlert, ballColorSwatch, loadGameConfig,
} from './app-core.js';

// ── Screen: Login ─────────────────────────────────────────────────────────────
register('login', () => {
  main().innerHTML = `
    <div id="screen-login">
      <h2>${ballColorSwatch('red', 'login-title-ball')} Ball Game</h2>
      <div id="login-alert"></div>
      <div id="login-tabs" style="display:flex;gap:8px;margin-bottom:20px">
        <button class="btn btn-primary" id="tab-login-btn" style="flex:1">Login</button>
        <button class="btn btn-ghost" id="tab-reg-btn" style="flex:1">Register</button>
      </div>
      <div id="form-login">
        <div class="form-group">
          <label>Email</label>
          <input type="email" id="login-email" autocomplete="email">
        </div>
        <div class="form-group">
          <label>Password</label>
          <input type="password" id="login-password" autocomplete="current-password">
        </div>
        <button class="btn btn-primary btn-full" id="do-login">Login</button>
      </div>
      <div id="form-register" style="display:none">
        <div class="form-group">
          <label>Email</label>
          <input type="email" id="reg-email" autocomplete="email">
        </div>
        <div class="form-group">
          <label>Username</label>
          <input type="text" id="reg-username" autocomplete="username">
        </div>
        <div class="form-group">
          <label>Password</label>
          <input type="password" id="reg-password" autocomplete="new-password">
        </div>
        <div class="form-group">
          <label>Confirm password</label>
          <input type="password" id="reg-password-confirm" autocomplete="new-password">
        </div>
        <div class="form-group">
          <label>Initial planet name</label>
          <input type="text" id="reg-planet-name">
        </div>
        <button class="btn btn-primary btn-full" id="do-register">Register</button>
      </div>
    </div>
  `;

  const showLoginTab = (which) => {
    el('form-login').style.display = which === 'login' ? '' : 'none';
    el('form-register').style.display = which === 'register' ? '' : 'none';
    el('tab-login-btn').className = which === 'login' ? 'btn btn-primary' : 'btn btn-ghost';
    el('tab-reg-btn').className = which === 'register' ? 'btn btn-primary' : 'btn btn-ghost';
  };
  el('tab-login-btn').onclick = () => showLoginTab('login');
  el('tab-reg-btn').onclick = () => showLoginTab('register');

  const doLogin = async () => {
    const email = el('login-email').value.trim();
    const password = el('login-password').value;
    if (!email || !password) return;
    try {
      el('do-login').disabled = true;
      const r = await api('POST', '/auth/login', { email, password });
      saveAuth(r.player, r.token);
      await afterLogin();
    } catch (e) {
      el('login-alert').innerHTML = alert_('err', errorMessage(e));
    } finally {
      if (el('do-login')) el('do-login').disabled = false;
    }
  };
  el('do-login').onclick = doLogin;
  ['login-email', 'login-password'].forEach(id =>
    el(id).addEventListener('keydown', e => { if (e.key === 'Enter') doLogin(); })
  );

  const doRegister = async () => {
    const email = el('reg-email').value.trim();
    const username = el('reg-username').value.trim();
    const password = el('reg-password').value;
    const passwordConfirm = el('reg-password-confirm').value;
    const planet_name = el('reg-planet-name').value.trim();
    if (!email || !username || !password || !passwordConfirm || !planet_name) return;
    if (password !== passwordConfirm) {
      el('login-alert').innerHTML = alert_('err', 'Passwords do not match');
      return;
    }
    try {
      el('do-register').disabled = true;
      const r = await api('POST', '/auth/register', { email, username, password, planet_name });
      saveAuth(r.player, r.token);
      await afterLogin({ showCapital: true, showMissionBriefing: true });
    } catch (e) {
      el('login-alert').innerHTML = alert_('err', errorMessage(e));
    } finally {
      if (el('do-register')) el('do-register').disabled = false;
    }
  };
  el('do-register').onclick = doRegister;
  ['reg-email', 'reg-username', 'reg-password', 'reg-password-confirm', 'reg-planet-name'].forEach(id =>
    el(id).addEventListener('keydown', e => { if (e.key === 'Enter') doRegister(); })
  );
});

// ── Tab bar ───────────────────────────────────────────────────────────────────
el('tab-bar').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-route]');
  if (!btn) return;
  navigate(btn.dataset.route);
});

el('bell-btn').addEventListener('click', openNotifDrawer);
el('account-btn').addEventListener('click', (e) => {
  e.stopPropagation();
  toggleAccountMenu();
});
el('profile-btn').addEventListener('click', () => { closeAccountMenu(); navigate('profile'); });
el('sound-menu-btn')?.addEventListener('click', () => { toggleSound(); closeAccountMenu(); });
el('music-menu-btn')?.addEventListener('click', () => { toggleMusic(); closeAccountMenu(); });
updateSoundButton();
updateMusicButton();
el('logout-btn').addEventListener('click', logout);
document.addEventListener('click', (e) => {
  if (!el('account-menu')?.contains(e.target)) closeAccountMenu();
});
document.addEventListener('click', (e) => {
  const btn = e.target?.closest?.('#mission-objective-btn');
  if (!btn) return;
  e.preventDefault();
  runMissionAction(btn.dataset.missionAction).catch(err => {
    showTopAlert('err', errorMessage(err));
  });
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeAccountMenu();
    closeMissionDrawer();
    closeNotifDrawer();
  }
});
el('mission-backdrop').addEventListener('click', closeMissionDrawer);
el('mission-close').addEventListener('click', closeMissionDrawer);
el('notif-backdrop').addEventListener('click', closeNotifDrawer);
el('notif-close').addEventListener('click', closeNotifDrawer);
el('notif-mark-read').addEventListener('click', markAllRead);
el('transfer-confirm').addEventListener('click', confirmTransfer);
el('transfer-cancel').addEventListener('click', closeTransfer);

// Delegate item transfer buttons (Load / Unload)
main().addEventListener('click', (e) => {
  const btn = e.target.closest('[data-direction]');
  if (!btn) return;
  openTransfer({
    direction: btn.dataset.direction,
    itemId: parseInt(btn.dataset.itemId),
    itemName: btn.dataset.itemName,
    max: parseInt(btn.dataset.max),
    planetId: parseInt(btn.dataset.planetId),
  });
});

// ── Boot ──────────────────────────────────────────────────────────────────────
(async function boot() {
  // Mobile-only: skip game init entirely on blocked desktop hosts.
  if (document.documentElement.classList.contains('desktop-blocked')) return;
  await loadGameConfig();
  if (S.token && S.player) {
    await afterLogin();
  } else {
    updateAccountMenu();
    updateMissionButton();
    navigate('login');
  }
})();


// ── UI sounds ─────────────────────────────────────────────────────────────────
document.addEventListener('click', e => {
  const btn = e.target.closest('button, [role="button"]');
  if (!btn || btn.disabled || btn.getAttribute('aria-disabled') === 'true') return;
  if (btn.id === 'sound-menu-btn' || btn.id === 'music-menu-btn') return;
  const strongAction = btn.matches('.btn-primary, .mission-cta, .mission-objective-pill, #ship-upgrade, .module-upgrade, #colonize-btn, #empty-move-btn, #profile-save, #do-login, #do-register');
  const dangerAction = btn.matches('.btn-danger, .sensor-attack-btn');
  playUiSound(dangerAction ? 'conquest' : strongAction ? 'confirm' : 'click');
}, true);
