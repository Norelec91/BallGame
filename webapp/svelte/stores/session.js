// Session store: player/ship bridges + auth actions, reusing app-core's network/auth logic. afterLogin
// (app-core) loads state, starts SSE, and navigates — the Svelte shell reacts via the route store.
import { sStore } from '../store.js';
import { api, saveAuth, afterLogin, logout, refreshCurrentPlayer } from '../../lib/app-core.js';

export const player = sStore('player');
export const ship = sStore('ship');

export async function login(username, password) {
  const r = await api('POST', '/auth/login', { username, password });
  saveAuth(r.player, r.token);
  await afterLogin();
}

export async function registerAccount(username, password, confirm_password, planet_name) {
  const r = await api('POST', '/auth/register', { username, password, confirm_password, planet_name });
  saveAuth(r.player, r.token);
  await afterLogin({ showCapital: true });
}

export { logout, refreshCurrentPlayer, afterLogin };
