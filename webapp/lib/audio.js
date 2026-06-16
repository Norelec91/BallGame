'use strict';

/* Audio: UI sound effects and the ambient music rotation (load, playback, tab-focus handling).
 * Depends only on app-state (S.soundEnabled/musicEnabled) and api.js (the music-track listing);
 * DOM/Audio/window are browser globals. Preference persistence is injected via setAudioHooks so this
 * stays a leaf module.
 */

import { S } from './app-state.js';
import { api } from './api.js';

const el = (id) => document.getElementById(id);

// Injected by app-core: persist a sound/music preference (quota-safe write).
let _persistPref = () => {};
function setAudioHooks({ persistPref } = {}) { if (persistPref) _persistPref = persistPref; }

const UI_SOUND_FILES = {
  click: 'ui_click.wav',
  hover: 'ui_hover_tick.wav',
  confirm: 'ui_confirm.wav',
  deny: 'ui_deny.wav',
  notification: 'ui_notification_ping.wav',
  mission: 'ui_mission_complete.wav',
  conquest: 'ui_conquest_confirm.wav',
};
const _soundCache = {};
// Ambient soundtrack: every audio file in webapp/sounds/music/ is a rotation track.
// The list is fetched once from the backend (which lists that folder), then the
// tracks rotate endlessly, advancing to the next on `ended`. Add or remove a file
// in that folder to change the rotation — no code change needed. The list is
// shuffled once per page load so the rotation order varies between sessions.
let _ambientMusic = null;
let _ambientTracks = null;          // null = not loaded yet; [] = loaded, none found
let _ambientTracksPromise = null;
let _ambientTrackIndex = 0;
let _musicResumeAfterFocus = false;
let _musicUnlockArmed = false;
// Fisher–Yates in-place shuffle, returning the same array for convenience.
function _shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}
function _loadAmbientTracks() {
  if (_ambientTracksPromise) return _ambientTracksPromise;
  _ambientTracksPromise = api('GET', '/config/music-tracks')
    .then(list => { _ambientTracks = Array.isArray(list) ? _shuffle(list.slice()) : []; return _ambientTracks; })
    .catch(() => { _ambientTracks = []; return _ambientTracks; });
  return _ambientTracksPromise;
}
function _soundUrl(file) {
  // Absolute server-root path — webapp/sounds is served at /sounds. Do NOT use
  // new URL(`./sounds/${file}`, import.meta.url): Vite rewrites that dynamic form into an asset-glob
  // lookup that's empty here (the sounds are static server files, not bundled assets), so it resolved to
  // /svelte-dist/undefined and every sound/music load 404'd.
  return `/sounds/${file}`;
}
function _audioFor(name) {
  const file = UI_SOUND_FILES[name] || UI_SOUND_FILES.click;
  if (!_soundCache[file]) {
    const a = new Audio(_soundUrl(file));
    a.preload = 'auto';
    a.volume = 0.55;
    _soundCache[file] = a;
  }
  return _soundCache[file];
}
function playUiSound(name = 'click') {
  if (!S.soundEnabled) return;
  try {
    const src = _audioFor(name);
    const a = src.cloneNode();
    a.volume = src.volume;
    a.play().catch(() => {});
  } catch (_) {}
}
function _isAppWrapped() {
  // True when running as an installed PWA (standalone) or inside a Capacitor native wrapper, as opposed
  // to a plain browser tab.
  try {
    const cap = window.Capacitor;
    if (cap && (typeof cap.isNativePlatform !== 'function' || cap.isNativePlatform())) return true;
    if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return true;
    if (window.navigator && window.navigator.standalone === true) return true;  // iOS home-screen webapp
  } catch (_) {}
  return false;
}
function _isMobile() {
  try {
    if (navigator.userAgentData && typeof navigator.userAgentData.mobile === 'boolean') return navigator.userAgentData.mobile;
    return /Android|iPhone|iPad|iPod|Mobile|Silk|Kindle|BlackBerry|Opera Mini|IEMobile/i.test(navigator.userAgent || '');
  } catch (_) {
    return false;
  }
}
function _gameHasAudioFocus() {
  // Background music ONLY on a desktop browser tab: there the music keeps playing when the tab is hidden
  // or the window loses focus (only the autoplay policy gates the first play, via the gesture-retry in
  // _handleMusicPlayBlocked). On mobile browsers, in an installed PWA, or inside a Capacitor wrapper, keep
  // the original behaviour and pause when hidden/blurred.
  if (!_isAppWrapped() && !_isMobile()) return true;
  return document.visibilityState !== 'hidden' && document.hasFocus();
}
function _pauseMusic(reset = false) {
  if (!_ambientMusic) return;
  try {
    _ambientMusic.pause();
    if (reset) _ambientMusic.currentTime = 0;
  } catch (_) {}
}
function _armMusicUnlockRetry() {
  if (_musicUnlockArmed) return;
  _musicUnlockArmed = true;
  const retry = () => {
    document.removeEventListener('pointerdown', retry, true);
    document.removeEventListener('touchstart', retry, true);
    document.removeEventListener('keydown', retry, true);
    _musicUnlockArmed = false;
    if (S.musicEnabled && _gameHasAudioFocus()) startGameMusic();
  };
  document.addEventListener('pointerdown', retry, { once: true, capture: true });
  document.addEventListener('touchstart', retry, { once: true, capture: true });
  document.addEventListener('keydown', retry, { once: true, capture: true });
}
function _handleMusicPlayBlocked() {
  if (!S.musicEnabled || !_gameHasAudioFocus()) return;
  _armMusicUnlockRetry();
}
function _playMusicAudio(audio) {
  if (!_gameHasAudioFocus()) {
    _musicResumeAfterFocus = true;
    _pauseMusic(false);
    return;
  }
  audio.play().catch(_handleMusicPlayBlocked);
}
function playMusic(name = 'ambient') {
  if (!S.musicEnabled) {
    stopMusic();
    return;
  }
  if (name !== 'ambient') return;
  if (!_gameHasAudioFocus()) {
    _musicResumeAfterFocus = true;
    _pauseMusic(false);
    return;
  }
  if (!_ambientTracks) {
    // Track list not loaded yet: fetch the folder listing, then retry once.
    _loadAmbientTracks().then(() => { if (S.musicEnabled && _gameHasAudioFocus()) playMusic(name); });
    return;
  }
  if (_ambientTracks.length === 0) return;
  try {
    if (!_ambientMusic) {
      _ambientTrackIndex %= _ambientTracks.length;
      _ambientMusic = new Audio(_soundUrl('music/' + _ambientTracks[_ambientTrackIndex]));
      _ambientMusic.preload = 'auto';
      _ambientMusic.volume = 0.42;
      // Advance to the next track when the current one ends, wrapping back to the start.
      _ambientMusic.onended = () => {
        _ambientTrackIndex = (_ambientTrackIndex + 1) % _ambientTracks.length;
        _ambientMusic.src = _soundUrl('music/' + _ambientTracks[_ambientTrackIndex]);
        _playMusicAudio(_ambientMusic);
      };
    }
    if (_ambientMusic.paused) _playMusicAudio(_ambientMusic);
  } catch (_) {}
}
function stopMusic() {
  _musicResumeAfterFocus = false;
  _pauseMusic(true);
}
// Skip to the next track in the rotation immediately (same advance as the natural `onended`).
function nextMusic() {
  if (!S.musicEnabled) return;
  if (!_ambientTracks) {
    _loadAmbientTracks().then(() => { if (S.musicEnabled) nextMusic(); });
    return;
  }
  if (_ambientTracks.length === 0) return;
  if (!_ambientMusic) { playMusic(); return; }   // not started yet → just start the rotation
  _ambientTrackIndex = (_ambientTrackIndex + 1) % _ambientTracks.length;
  _ambientMusic.src = _soundUrl('music/' + _ambientTracks[_ambientTrackIndex]);
  _playMusicAudio(_ambientMusic);
}
function startGameMusic() {
  if (!S.musicEnabled) {
    stopMusic();
    return;
  }
  if (!_gameHasAudioFocus()) {
    _musicResumeAfterFocus = true;
    _pauseMusic(false);
    return;
  }
  playMusic();
}
function handleMusicFocusChange() {
  if (!S.musicEnabled) return;
  if (!_gameHasAudioFocus()) {
    const playing = _ambientMusic && !_ambientMusic.paused && !_ambientMusic.ended;
    if (playing) _musicResumeAfterFocus = true;
    _pauseMusic(false);
    return;
  }
  if (_musicResumeAfterFocus) {
    _musicResumeAfterFocus = false;
    startGameMusic();
  }
}
document.addEventListener('visibilitychange', handleMusicFocusChange);
window.addEventListener('blur', handleMusicFocusChange);
window.addEventListener('focus', () => setTimeout(handleMusicFocusChange, 0));
window.addEventListener('pagehide', handleMusicFocusChange);
window.addEventListener('pageshow', () => setTimeout(handleMusicFocusChange, 0));
function updateSoundButton() {
  const btn = el('sound-menu-btn');
  if (!btn) return;
  btn.classList.toggle('sound-off', !S.soundEnabled);
  btn.textContent = `Sound: ${S.soundEnabled ? 'On' : 'Off'}`;
  btn.title = S.soundEnabled ? 'Sound on' : 'Sound off';
  btn.setAttribute('aria-label', btn.title);
}
function updateMusicButton() {
  const btn = el('music-menu-btn');
  if (!btn) return;
  btn.classList.toggle('music-off', !S.musicEnabled);
  btn.textContent = `Music: ${S.musicEnabled ? 'On' : 'Off'}`;
  btn.title = S.musicEnabled ? 'Music on' : 'Music off';
  btn.setAttribute('aria-label', btn.title);
}
function toggleSound() {
  S.soundEnabled = !S.soundEnabled;
  _persistPref('sound_enabled', S.soundEnabled ? '1' : '0');
  updateSoundButton();
  if (S.soundEnabled) playUiSound('confirm');
}
function toggleMusic() {
  S.musicEnabled = !S.musicEnabled;
  _persistPref('music_enabled', S.musicEnabled ? '1' : '0');
  updateMusicButton();
  if (S.musicEnabled) startGameMusic();
  else stopMusic();
  playUiSound('confirm');
}

export {
  playUiSound, playMusic, stopMusic, startGameMusic, nextMusic,
  updateSoundButton, updateMusicButton, toggleSound, toggleMusic, setAudioHooks,
};
