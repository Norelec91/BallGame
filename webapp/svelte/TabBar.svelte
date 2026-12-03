<script>
  // Bottom tab bar (replaces the vanilla #tab-bar + its app-boot click listener). Hidden on login.
  import { navigate, GAME } from '../lib/app-core.js';
  import { route, navParams } from './stores/route.js';

  const TABS = [
    { route: 'ship', label: 'Ship', icon: 'rts-ship' },
    { route: 'planet', label: 'Planet', icon: 'rts-planet' },
    { route: 'map', label: 'Space Map', icon: 'rts-map' },
    { route: 'myplanets', label: 'My Planets', icon: 'rts-planets' },
    { route: 'forge', label: 'Forge', icon: 'rts-tool' },
  ].filter((t) => t.route !== 'forge' || GAME.FORGE_ENABLED);   // Forge switch (game/constants.FORGE_ENABLED)

  // No tab is "current" while inspecting another player's ship (route is 'ship' but it's a foreign,
  // read-only view), so the Ship tab doesn't light up for a ship that isn't yours.
  $: activeRoute = ($route === 'ship' && $navParams?.inspect) ? null : $route;
</script>

<!-- Rendered into the existing #tab-bar <nav> (its display is toggled on login by _doNavigate). Buttons
     own their active state reactively, so _doNavigate no longer touches them. -->
{#each TABS as t (t.route)}
  <button data-route={t.route} class:active={activeRoute === t.route} on:click={() => navigate(t.route)}>
    <svg class="rts-icon" aria-hidden="true"><use href="#{t.icon}"></use></svg>{t.label}
  </button>
{/each}
