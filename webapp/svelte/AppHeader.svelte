<script>
  // Full top bar / header (mounted into #top-bar), replacing the static buttons + app-boot's wiring and
  // the app-core DOM updaters (updateBell/updateAccountMenu/updateSoundButton/updateMusicButton become
  // no-ops on the removed elements). Owns: ship status (<Topbar/>), rankings, bell+badge, and the
  // account menu (profile / sound / music / logout). Reads state reactively from the shared stores.
  // (Named AppHeader to avoid a case-only filename clash with Topbar.svelte on case-insensitive FS.)
  import {
    S, navigate, openNotifDrawer, logout, toggleSound, toggleMusic, nextMusic, fmtNumber, showTopAlert,
  } from '../lib/app-core.js';
  import { BETA_NOTICE } from '../lib/beta.js';
  import { sStore } from './store.js';
  import { route } from './stores/route.js';
  import { clickOutside } from './actions/clickOutside.js';
  import Topbar from './Topbar.svelte';
  import Icon from './ui/Icon.svelte';

  const player = sStore('player');
  const unreadCount = sStore('unreadCount');
  const soundEnabled = sStore('soundEnabled');
  const musicEnabled = sStore('musicEnabled');

  let accountOpen = false;
  $: bellShown = !!$player && $route !== 'login';
  $: rankingsShown = !!$player && $route !== 'login';
  $: hasUnread = ($unreadCount || 0) > 0;
  $: countLabel = ($unreadCount || 0) > 99 ? '99+' : fmtNumber($unreadCount || 0);

  function openRankings() { accountOpen = false; S.leaderboardOpen = true; }
  function openBell() { accountOpen = false; openNotifDrawer(); }
  function goProfile() { accountOpen = false; navigate('profile'); }
  // Close the menu FIRST, then skip the track — so even if nextMusic() throws the menu still closes.
  function skipMusic() { accountOpen = false; nextMusic(); }
</script>

<div class="topbar-brand" id="topbar-ship-status" aria-label="Ship status"><Topbar /></div>

{#if rankingsShown}
  <button class="beta-chip" type="button" title="Beta: the game will be wiped soon" on:click={() => showTopAlert('warn', BETA_NOTICE)}>BETA</button>
  <button id="rankings-btn" title="Rankings" aria-label="Rankings" on:click={openRankings}>
    <Icon name="trophy" cls="icon-warn" />
  </button>
{/if}

<button id="bell-btn" title="Notifications" class:has-unread={hasUnread} style:display={bellShown ? 'inline-flex' : 'none'} on:click={openBell}>
  <Icon name="bell" cls="icon-warn" />
  <span id="bell-count" style:display={hasUnread ? 'block' : 'none'}>{countLabel}</span>
</button>

<div class="account-menu" id="account-menu" class:open={accountOpen} use:clickOutside={() => (accountOpen = false)}>
  <button class="title" id="account-btn" type="button" aria-haspopup="true" aria-expanded={accountOpen}
    disabled={!$player} on:click={() => (accountOpen = !accountOpen)}>{$player?.username || ''}</button>
  <div class="account-dropdown" id="account-dropdown">
    <button type="button" id="profile-btn" on:click={goProfile}>Manage profile</button>
    <button type="button" id="sound-menu-btn" class:sound-off={!$soundEnabled} on:click={toggleSound}>Sound: {$soundEnabled ? 'On' : 'Off'}</button>
    <button type="button" id="music-menu-btn" class:music-off={!$musicEnabled} on:click={toggleMusic}>Music: {$musicEnabled ? 'On' : 'Off'}</button>
    <button type="button" id="next-music-btn" on:click={skipMusic}>Next music</button>
    <button type="button" id="logout-btn" on:click={logout}>Exit</button>
  </div>
</div>
