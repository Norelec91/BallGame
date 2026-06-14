<script>
  // Bottom tab bar (replaces the vanilla #tab-bar + its app-boot click listener and the
  // applyOnboardingGate tab visibility). Hidden on login; during scripted onboarding Forge/My Planets
  // are hidden and Space Map is hidden until the map beat / 4/4, mirroring applyOnboardingGate.
  import { S, navigate, onboardingStep } from '../lib/app-core.js';
  import { route, navParams } from './stores/route.js';
  import { missionObjective } from './stores/onboarding.js';
  import { onbFocus } from './actions/onboarding.js';

  const TABS = [
    { route: 'ship', label: 'Ship', icon: 'rts-ship' },
    { route: 'planet', label: 'Planet', icon: 'rts-planet' },
    { route: 'map', label: 'Space Map', icon: 'rts-map' },
    { route: 'myplanets', label: 'My Planets', icon: 'rts-planets' },
    { route: 'forge', label: 'Forge', icon: 'rts-tool' },
  ];

  // $missionObjective is a reactive dependency so the gate re-evaluates as onboarding advances.
  $: step = ($missionObjective, onboardingStep());
  $: active = !!step;
  // Read the reactive store ($missionObjective), not S.missionObjective: the latter is an untracked proxy
  // property, so the reactive line would never re-run and the map-tab unlock (actionKind === 'map') would
  // stay stale when onboarding advances to the voyage beat.
  $: actionKind = String($missionObjective?.action || '').split(':')[0];
  $: allowMap = step === '4/4' || actionKind === 'map';
  // No tab is "current" while inspecting another player's ship (route is 'ship' but it's a foreign,
  // read-only view), so the Ship tab doesn't light up for a ship that isn't yours.
  $: activeRoute = ($route === 'ship' && $navParams?.inspect) ? null : $route;
  $: hidden = (r) => {
    if (!active) return false;
    if (r === 'forge' || r === 'myplanets') return true;
    if (r === 'map') return !allowMap;
    return false;
  };
</script>

<!-- Rendered into the existing #tab-bar <nav> (its display is toggled on login by _doNavigate). Buttons
     own their active state + the onboarding gate reactively, so _doNavigate / applyOnboardingGate no
     longer touch them. -->
{#each TABS as t (t.route)}
  <button data-route={t.route} class:active={activeRoute === t.route} style:display={hidden(t.route) ? 'none' : ''}
    disabled={hidden(t.route)} use:onbFocus={`tab:${t.route}`} on:click={() => navigate(t.route)}>
    <svg class="rts-icon" aria-hidden="true"><use href="#{t.icon}"></use></svg>{t.label}
  </button>
{/each}
