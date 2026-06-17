<script>
  // Badge for sanctuary planets — mirrors CapitalBadge.
  import Icon from './Icon.svelte';
  export let full = true;
</script>

<span class="chip chip-accent sanctuary-badge"><Icon name="shield" /> {full ? 'Sanctuary' : ''}</span>
