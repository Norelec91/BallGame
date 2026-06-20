'use strict';

/* API client: fetch wrapper with auth-token attach, server-clock sync, sliding-token renewal, and
 * client-side mutation dedup/serialization. Depends only on app-state (S). The two app couplings —
 * logout on 401 and persisting a renewed token — are injected via setApiHooks so this stays a leaf.
 */

import { S } from './app-state.js';

const API = (() => {
  const base = window.BALL_SERVER_URL
    ? window.BALL_SERVER_URL.replace(/\/$/, '')
    : window.location.origin;
  return base + '/api';
})();

// Server-clock sync state. The HTTP Date header is WHOLE-SECOND precision, so recomputing the offset
// on every response makes it jitter by up to ±1s — which jerks time-based ship interpolation back and
// forth. So sync once, then only re-adopt the offset on a real drift beyond the rounding noise.
let _clockSynced = false;
const CLOCK_RESYNC_THRESHOLD_MS = 2000;

// Injected by app-core (setApiHooks): drop the dead session on a 401, and persist a renewed token.
let _onUnauthorized = () => {};
let _persistToken = () => {};
function setApiHooks({ onUnauthorized, persistToken } = {}) {
  if (onUnauthorized) _onUnauthorized = onUnauthorized;
  if (persistToken) _persistToken = persistToken;
}

function isNetworkError(err) {
  const msg = String(err?.message || err || '').toLowerCase();
  return err instanceof TypeError ||
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('load failed') ||
    msg.includes('network request failed');
}

function errorMessage(err, fallback = 'Something went wrong.') {
  if (isNetworkError(err)) {
    return 'Connection error. Check the server or your network, then try again.';
  }
  const msg = String(err?.message || err || '').trim();
  return msg || fallback;
}

// Mutating requests are smoothed client-side so a user mashing a button cannot
// spam the server: identical in-flight mutations share one request (dedup), and
// distinct mutations are serialized in order so they never overlap. There is no
// fixed delay between them by default (MIN_MUTATION_INTERVAL_MS = 0) — the server's
// token bucket is the authoritative rate limit; raise the constant to reintroduce a
// minimum spacing. Reads (GET) are never delayed and may still run in parallel.
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const MIN_MUTATION_INTERVAL_MS = 0;
const _inFlightMutations = new Map();    // key -> Promise, collapses duplicate clicks
let _mutationChain = Promise.resolve();  // serializes mutations in order (no overlap)
let _lastMutationAt = 0;

async function _rawApi(method, path, body) {
  const opts = {
    method,
    headers: { 'Content-Type': 'application/json' },
  };
  if (S.token) opts.headers['Authorization'] = `Bearer ${S.token}`;
  if (body !== undefined) opts.body = JSON.stringify(body);

  let res;
  try {
    res = await fetch(API + path, opts);
  } catch (err) {
    throw new Error(errorMessage(err));
  }

  const serverDate = res.headers.get('Date');
  const serverTime = serverDate ? Date.parse(serverDate) : NaN;
  if (!Number.isNaN(serverTime)) {
    const offset = serverTime - Date.now();
    // Adopt on first sync, then keep it stable: only re-sync on a real drift (device sleep, NTP step),
    // not the ±1s noise from the second-precision Date header — otherwise the ship jitters each call.
    if (!_clockSynced || Math.abs(offset - S.serverClockOffsetMs) > CLOCK_RESYNC_THRESHOLD_MS) {
      S.serverClockOffsetMs = offset;
      _clockSynced = true;
    }
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: res.statusText }));
    // A 401 on an authenticated call means our token expired or was revoked: drop the
    // dead session and bounce to login instead of looping on failing requests.
    if (res.status === 401 && S.token) _onUnauthorized();
    throw new Error(err.detail || res.statusText);
  }
  // Sliding session renewal: the server returns a fresh token before the old one lapses
  // (X-Auth-Token); adopt it so an active session never expires mid-play.
  const renewedToken = res.headers.get('X-Auth-Token');
  if (renewedToken && renewedToken !== S.token) {
    S.token = renewedToken;
    _persistToken(renewedToken);
  }
  // No-content responses (e.g. 204 from DELETE endpoints) have an empty body — don't JSON.parse it.
  if (res.status === 204 || res.status === 205) return null;
  const text = await res.text();
  if (!text) return null;
  try { return JSON.parse(text); }
  catch { throw new Error('Invalid response from server'); }   // non-JSON 2xx body (e.g. a proxy/CDN error page)
}

function api(method, path, body) {
  if (!MUTATING_METHODS.has(method.toUpperCase())) {
    return _rawApi(method, path, body);
  }

  const key = `${method.toUpperCase()} ${path} ${body === undefined ? '' : JSON.stringify(body)}`;
  const existing = _inFlightMutations.get(key);
  if (existing) return existing;  // identical mutation already in flight — reuse it

  const send = _mutationChain.then(async () => {
    const wait = MIN_MUTATION_INTERVAL_MS - (Date.now() - _lastMutationAt);
    if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
    _lastMutationAt = Date.now();
    return _rawApi(method, path, body);
  });
  // Keep the chain advancing whether the request succeeds or fails, but do not let
  // the chain swallow the caller's error.
  _mutationChain = send.then(() => {}, () => {});
  const tracked = send.finally(() => { _inFlightMutations.delete(key); });
  _inFlightMutations.set(key, tracked);
  return tracked;
}

export { API, api, errorMessage, isNetworkError, setApiHooks };
