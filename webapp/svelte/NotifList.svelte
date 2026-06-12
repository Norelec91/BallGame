<script>
  // Reactive notifications list (mounted into #notif-list), replacing app-core's renderNotifList. Reads
  // S.notifications; the drawer open/close + mark-read stay vanilla for now (the SSE handler reassigns
  // S.notifications so this re-renders on new notifications).
  import { sStore } from './store.js';
  import { esc, ts } from '../app-core.js';

  const notifications = sStore('notifications');
</script>

{#if !$notifications || !$notifications.length}
  <div class="notif-empty">NO NOTIFICATIONS</div>
{:else}
  {#each $notifications as n}
    <div class="notif-item {n.read ? '' : 'unread'}">
      <div>{@html esc(n.text)}</div>
      <div class="notif-time">{ts(n.created_at)}</div>
    </div>
  {/each}
{/if}
