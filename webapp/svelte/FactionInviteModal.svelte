<script>
  // Faction invite modal — driven by the live 'faction_invite' SSE event (a leader invited this player).
  // Shows a yes/no choice; multiple invites queue and are shown one at a time. Always mounted via
  // ModalsHost so it can appear on any screen.
  import { onDestroy } from 'svelte';
  import { api, onSSEEvent, showTopAlert, errorMessage } from '../lib/app-core.js';
  import Icon from './ui/Icon.svelte';

  let queue = [];        // pending invites received this session
  let current = null;    // the invite currently shown
  let busy = false;

  function showNext() {
    current = queue.length ? queue[0] : null;
  }
  function dequeue() {
    queue = queue.slice(1);
    showNext();
  }

  const off = onSSEEvent('faction_invite', (inv) => {
    if (!inv || !inv.id) return;
    if (queue.some((q) => q.id === inv.id)) return;   // de-dupe re-delivery
    queue = [...queue, inv];
    if (!current) showNext();
  });
  onDestroy(() => off && off());

  async function accept() {
    if (!current || busy) return;
    busy = true;
    try {
      await api('POST', `/factions/invites/${current.id}/accept`);
      showTopAlert('ok', `You joined ${current.faction_name}.`);
      dequeue();
    } catch (e) {
      showTopAlert('err', errorMessage(e));
      dequeue();   // a stale/invalid invite shouldn't get stuck on screen
    } finally {
      busy = false;
    }
  }

  async function decline() {
    if (!current || busy) return;
    busy = true;
    try {
      await api('POST', `/factions/invites/${current.id}/decline`);
      dequeue();
    } catch (e) {
      showTopAlert('err', errorMessage(e));
      dequeue();
    } finally {
      busy = false;
    }
  }
</script>

{#if current}
  <div class="rts-modal open">
    <div class="rts-modal-box">
      <div class="rts-modal-header">
        <div class="rts-modal-title">Faction invite</div>
      </div>
      <div class="rts-modal-body">
        <p><strong>{current.inviter_username}</strong> invited you to join the faction
          <strong>{current.faction_name}</strong> [{current.faction_tag}].</p>
        <p class="text-muted">Do you accept?</p>
      </div>
      <div class="rts-modal-compose">
        <button class="btn btn-ghost" type="button" disabled={busy} on:click={decline}>
          <Icon name="close" /> No
        </button>
        <button class="btn btn-primary" type="button" disabled={busy} on:click={accept}>
          <Icon name="ok" /> Yes
        </button>
      </div>
    </div>
  </div>
{/if}
