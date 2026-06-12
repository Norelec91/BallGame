<script>
  // Root UI overlay. Mounted (at the flip) into #ui-overlay — a sibling of the persistent WebGL stage
  // canvas inside #app, NOT replacing #app — so the galaxy/planet 3D keeps rendering on the stage
  // behind this DOM. Renders the chrome (header, mission bar, tab bar, top alert) + the screen Router.
  // Boot/auth/SSE stay in app-core/app-boot (reused); this just renders the shell reactively from S.
  // The drawers + transfer modal remain vanilla in index.html (siblings in #app, overlaying everything).
  import { route } from './stores/route.js';
  import AppHeader from './AppHeader.svelte';
  import TabBar from './TabBar.svelte';
  import TopAlert from './TopAlert.svelte';
  import Router from './Router.svelte';

  $: chromeHidden = $route === 'login';
</script>

<header id="top-bar" style:display={chromeHidden ? 'none' : 'flex'}><AppHeader /></header>
<div id="mission-objective-bar" aria-live="polite"></div>
<div id="main"><Router /></div>
<TabBar />
<div id="top-alert"><TopAlert /></div>
