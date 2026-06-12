<script>
  // Screen router (replaces app-core's register()/_doNavigate render + the mountScreen bridge). Renders
  // the active screen into #main from the route store; {#key $navSeq} remounts on every navigation so
  // each screen's onMount/onDestroy fires (matching the old mountScreen always-remount behaviour).
  // Inert until App.svelte mounts it at the flip. #main is the DOM overlay; the 3D (map galaxy / planet
  // globe) renders on the WebGL stage behind it.
  import { sStore } from './store.js';
  import { route, navParams } from './stores/route.js';
  import Login from './Login.svelte';
  import Forge from './Forge.svelte';
  import Profile from './Profile.svelte';
  import PlayerProfile from './PlayerProfile.svelte';
  import MyPlanets from './MyPlanets.svelte';
  import Ship from './Ship.svelte';
  import Planet from './Planet.svelte';
  import AttackShip from './AttackShip.svelte';
  import MapScreen from './MapScreen.svelte';

  const navSeq = sStore('navSeq');

  const SCREENS = {
    login: Login, forge: Forge, profile: Profile, 'player-profile': PlayerProfile,
    myplanets: MyPlanets, ship: Ship, planet: Planet, 'attack-ship': AttackShip, map: MapScreen,
  };
  $: Comp = SCREENS[$route] || null;
</script>

<div id="main">
  {#key $navSeq}
    {#if Comp}
      <svelte:component this={Comp} {...($navParams || {})} />
    {:else if $route && $route !== 'login'}
      <div class="section">Screen not found: {$route}</div>
    {/if}
  {/key}
</div>
