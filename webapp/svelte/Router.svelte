<script>
  // Screen router (replaces app-core's register()/_doNavigate render + the old mount.js bridge). Renders
  // the active screen into #main from the route store; {#key $navSeq} remounts on every navigation so
  // each screen's onMount/onDestroy fires. Mounted into #main by main.js. #main is the DOM overlay; the
  // 3D (map galaxy / planet globe) renders on the WebGL stage behind it.
  import { sStore } from './store.js';
  import { route, navParams } from './stores/route.js';
  import Login from './Login.svelte';
  import Forge from './Forge.svelte';
  import Profile from './Profile.svelte';
  import PlayerProfile from './PlayerProfile.svelte';
  import Faction from './Faction.svelte';
  import FactionChat from './FactionChat.svelte';
  import TerminalChat from './TerminalChat.svelte';
  import MyPlanets from './MyPlanets.svelte';
  import Ship from './Ship.svelte';
  import Planet from './Planet.svelte';
  import AttackShip from './AttackShip.svelte';
  import Map from './Map.svelte';

  const navSeq = sStore('navSeq');

  const SCREENS = {
    login: Login, forge: Forge, profile: Profile, 'player-profile': PlayerProfile,
    faction: Faction, 'faction-chat': FactionChat, 'terminal-chat': TerminalChat,
    myplanets: MyPlanets, ship: Ship, planet: Planet, 'attack-ship': AttackShip, map: Map,
  };
  $: Comp = SCREENS[$route] || null;
</script>

{#key $navSeq}
  {#if Comp}
    <svelte:component this={Comp} {...($navParams || {})} />
  {:else if $route && $route !== 'login'}
    <div class="section">Screen not found: {$route}</div>
  {/if}
{/key}
