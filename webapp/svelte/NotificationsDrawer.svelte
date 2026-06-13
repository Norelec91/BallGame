<script>
  // Notifications drawer — owns its own #notif-drawer root and toggles `.open` declaratively from
  // S.notifOpen (the CSS keys off #notif-drawer.open). Replaces app-core's openNotifDrawer/closeNotifDrawer
  // DOM + app-boot's notif listeners.
  import { sStore } from './store.js';
  import { closeNotifDrawer, markAllRead } from '../lib/app-core.js';
  import NotifList from './NotifList.svelte';
  import Icon from './ui/Icon.svelte';

  const notifOpen = sStore('notifOpen');
</script>

<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
<div id="notif-drawer" class:open={$notifOpen}>
  <div id="notif-backdrop" on:click={closeNotifDrawer}></div>
  <div id="notif-panel">
    <div id="notif-header" class="drawer-header">
      <h3>Notifications</h3>
      <div class="drawer-header-actions">
        <button class="btn btn-ghost drawer-action" id="notif-mark-read" on:click={markAllRead}>Mark read</button>
        <button class="btn btn-ghost btn-icon drawer-close" id="notif-close" aria-label="Close" on:click={closeNotifDrawer}><Icon name="close" /></button>
      </div>
    </div>
    <div id="notif-list"><NotifList /></div>
  </div>
</div>
