<script>
  // Declarative replacement for alert_(type, msg).
  import Icon from './Icon.svelte';
  export let type = 'info';
  export let msg = '';
  const ICONS = { err: 'warn', ok: 'ok', info: 'info' };
</script>

<div class="alert alert-{type}"><Icon name={ICONS[type] || 'info'} /> <span>{msg}</span></div>
