<script>
  // Declarative replacement for capitalBadge().
  import Icon from './Icon.svelte';
  export let full = true;
</script>

<span class="capital-badge"><Icon name="capital" /> {full ? 'Capital' : ''}</span>
