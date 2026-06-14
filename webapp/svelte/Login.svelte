<script>
  // Login / Register screen — ported from the login route in app-boot.js. Reuses the auth flow from
  // app-core (api, saveAuth, afterLogin); the rest of app-boot (boot, tab bar, account menu, sounds)
  // stays vanilla engine. afterLogin navigates away, which unmounts this via the route subscription.
  import { S, api, errorMessage, saveAuth, afterLogin } from '../lib/app-core.js';
  import { ensureEngine } from '../lib/game-engine.js';
  import Alert from './ui/Alert.svelte';
  import BallSwatch from './ui/BallSwatch.svelte';

  let tab = 'login';
  let alertMsg = '';
  let busy = false;

  let username = '';
  let password = '';
  let regUsername = '';
  let regPassword = '';
  let regConfirm = '';
  let regPlanet = '';

  async function doLogin() {
    if (!username.trim() || !password) return;
    busy = true;
    alertMsg = '';
    try {
      const r = await api('POST', '/auth/login', { username: username.trim(), password });
      saveAuth(r.player, r.token);
      await afterLogin();
      ensureEngine().catch((e) => console.warn('engine boot:', e));  // warm up the persistent world (mirrors boot's resume path)
    } catch (e) {
      alertMsg = errorMessage(e);
    } finally {
      busy = false;
    }
  }

  async function doRegister() {
    if (!regUsername.trim() || !regPassword || !regConfirm || !regPlanet.trim()) return;
    if (regPassword !== regConfirm) { alertMsg = 'Passwords do not match'; return; }
    busy = true;
    alertMsg = '';
    try {
      const r = await api('POST', '/auth/register', {
        username: regUsername.trim(), password: regPassword,
        confirm_password: regConfirm, planet_name: regPlanet.trim(),
      });
      saveAuth(r.player, r.token);
      await afterLogin({ showCapital: true });
      ensureEngine().catch((e) => console.warn('engine boot:', e));  // warm up the persistent world (mirrors boot's resume path)
    } catch (e) {
      alertMsg = errorMessage(e);
    } finally {
      busy = false;
    }
  }
</script>

<div id="screen-login">
  <h2><BallSwatch color="red" cls="login-title-ball" /> Ball Game</h2>
  <div id="login-alert">{#if alertMsg}<Alert type="err" msg={alertMsg} />{/if}</div>
  <div id="login-tabs" style="display:flex;gap:8px;margin-bottom:20px">
    <button class="btn {tab === 'login' ? 'btn-primary' : 'btn-ghost'}" style="flex:1" on:click={() => (tab = 'login')}>Login</button>
    <button class="btn {tab === 'register' ? 'btn-primary' : 'btn-ghost'}" style="flex:1" on:click={() => (tab = 'register')}>Register</button>
  </div>

  {#if tab === 'login'}
    <div id="form-login">
      <div class="form-group">
        <label for="login-username">Username</label>
        <input type="text" id="login-username" bind:value={username} autocomplete="username" maxlength="32"
          on:keydown={(e) => e.key === 'Enter' && doLogin()}>
      </div>
      <div class="form-group">
        <label for="login-password">Password</label>
        <input type="password" id="login-password" bind:value={password} autocomplete="current-password" maxlength="1024"
          on:keydown={(e) => e.key === 'Enter' && doLogin()}>
      </div>
      <button class="btn btn-primary btn-full" id="do-login" on:click={doLogin} disabled={busy}>Login</button>
    </div>
  {:else}
    <div id="form-register">
      <div class="form-group">
        <label for="reg-username">Username</label>
        <input type="text" id="reg-username" bind:value={regUsername} autocomplete="username" maxlength="32"
          on:keydown={(e) => e.key === 'Enter' && doRegister()}>
      </div>
      <div class="form-group">
        <label for="reg-password">Password</label>
        <input type="password" id="reg-password" bind:value={regPassword} autocomplete="new-password" maxlength="1024"
          on:keydown={(e) => e.key === 'Enter' && doRegister()}>
      </div>
      <div class="form-group">
        <label for="reg-password-confirm">Confirm password</label>
        <input type="password" id="reg-password-confirm" bind:value={regConfirm} autocomplete="new-password" maxlength="1024"
          on:keydown={(e) => e.key === 'Enter' && doRegister()}>
      </div>
      <div class="form-group">
        <label for="reg-planet-name">Initial planet name</label>
        <input type="text" id="reg-planet-name" bind:value={regPlanet} maxlength="32"
          on:keydown={(e) => e.key === 'Enter' && doRegister()}>
      </div>
      <button class="btn btn-primary btn-full" id="do-register" on:click={doRegister} disabled={busy}>Register</button>
    </div>
  {/if}
</div>
