<script>
  // Notifications drawer (mounted into #notif-drawer; the host element is passed in so the component
  // can toggle its .open class — which the existing CSS keys off — reactively from S.notifOpen).
  // Replaces app-core's openNotifDrawer/closeNotifDrawer DOM + app-boot's notif listeners.
  import { sStore } from './store.js';
  import { closeNotifDrawer, markAllRead, rtsIcon } from '../app-core.js';
  import NotifList from './NotifList.svelte';

  export let host = null;
  const notifOpen = sStore('notifOpen');
  $: if (host) host.classList.toggle('open', !!$notifOpen);
</script>

<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
<div id="notif-backdrop" on:click={closeNotifDrawer}></div>
<div id="notif-panel">
  <div id="notif-header" class="drawer-header">
    <h3>Notifications</h3>
    <div class="drawer-header-actions">
      <button class="btn btn-ghost drawer-action" id="notif-mark-read" on:click={markAllRead}>Mark read</button>
      <button class="btn btn-ghost btn-icon drawer-close" id="notif-close" aria-label="Close" on:click={closeNotifDrawer}>{@html rtsIcon('close')}</button>
    </div>
  </div>
  <div id="notif-list"><NotifList /></div>
</div>
