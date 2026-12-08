<script>
  // Host for the global, store-driven modals (rendered once, near the end of #app; .rts-modal is
  // position:fixed so placement doesn't matter). Each renders only when its S slice is set.
  import CombatPreviewModal from './CombatPreviewModal.svelte';
  import CombatResultModal from './CombatResultModal.svelte';
  import FactionInviteModal from './FactionInviteModal.svelte';
  import ChatLinkModal from './ChatLinkModal.svelte';
</script>

<CombatPreviewModal />
<CombatResultModal />
<FactionInviteModal />
<ChatLinkModal />
