<script>
  // Full top bar / header (mounted into #top-bar), replacing the static buttons + app-boot's wiring and
  // the app-core DOM updaters (updateBell/updateAccountMenu/updateSoundButton/updateMusicButton become
  // no-ops on the removed elements). Owns: ship status (<Topbar/>), rankings, bell+badge, and the
  // account menu (profile / sound / music / logout). Reads state reactively from the shared stores.
  // (Named AppHeader to avoid a case-only filename clash with Topbar.svelte on case-insensitive FS.)
  import { onMount } from 'svelte';
  import {
    navigate, openNotifDrawer, logout, toggleSound, toggleMusic, onboardingStep, fmtNumber,
  } from '../app-core.js';
  import { openLeaderboardDrawer } from '../app-leaderboard.js';
  import { sStore } from './store.js';
  import { route } from './stores/route.js';
  import { missionObjective } from './stores/onboarding.js';
  import Topbar from './Topbar.svelte';

  const player = sStore('player');
  const unreadCount = sStore('unreadCount');
  const soundEnabled = sStore('soundEnabled');
  const musicEnabled = sStore('musicEnabled');

  let accountOpen = false;
  $: bellShown = !!$player && $route !== 'login';
  $: rankingsShown = ($missionObjective, !onboardingStep());   // hidden during scripted onboarding
  $: hasUnread = ($unreadCount || 0) > 0;
  $: countLabel = ($unreadCount || 0) > 99 ? '99+' : fmtNumber($unreadCount || 0);

  function openRankings() { accountOpen = false; openLeaderboardDrawer(); }
  function openBell() { accountOpen = false; openNotifDrawer(); }
  function goProfile() { accountOpen = false; navigate('profile'); }

  // Close the account dropdown when clicking outside it.
  function onDocPointer(e) {
    if (accountOpen && !e.target.closest('#account-menu')) accountOpen = false;
  }
  onMount(() => {
    document.addEventListener('pointerdown', onDocPointer, true);
    return () => document.removeEventListener('pointerdown', onDocPointer, true);
  });
</script>

<div class="topbar-brand" id="topbar-ship-status" aria-label="Ship status"><Topbar /></div>

{#if rankingsShown}
  <button id="rankings-btn" title="Rankings" aria-label="Rankings" on:click={openRankings}>
    <svg class="rts-icon icon-warn" aria-hidden="true"><use href="#rts-trophy"></use></svg>
  </button>
{/if}

<button id="bell-btn" title="Notifications" class:has-unread={hasUnread} style:display={bellShown ? 'inline-flex' : 'none'} on:click={openBell}>
  <svg class="rts-icon icon-warn" aria-hidden="true"><use href="#rts-bell"></use></svg>
  <span id="bell-count" style:display={hasUnread ? 'block' : 'none'}>{countLabel}</span>
</button>

<div class="account-menu" id="account-menu" class:open={accountOpen}>
  <button class="title" id="account-btn" type="button" aria-haspopup="true" aria-expanded={accountOpen}
    disabled={!$player} on:click={() => (accountOpen = !accountOpen)}>{$player?.username || ''}</button>
  <div class="account-dropdown" id="account-dropdown">
    <button type="button" id="profile-btn" on:click={goProfile}>Manage profile</button>
    <button type="button" id="sound-menu-btn" class:sound-off={!$soundEnabled} on:click={toggleSound}>Sound: {$soundEnabled ? 'On' : 'Off'}</button>
    <button type="button" id="music-menu-btn" class:music-off={!$musicEnabled} on:click={toggleMusic}>Music: {$musicEnabled ? 'On' : 'Off'}</button>
    <button type="button" id="logout-btn" on:click={logout}>Exit</button>
  </div>
</div>
