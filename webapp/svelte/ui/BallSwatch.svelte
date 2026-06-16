<script>
  // Declarative replacement for ballColorSwatch(): the coloured ball dot.
  export let color = 'red';
  export let cls = '';
  $: c = color || 'red';
  $: label = `${String(c).charAt(0).toUpperCase()}${String(c).slice(1)} ball`;
</script>

<span class="ball-swatch ball-{c}{cls ? ' ' + cls : ''}" role="img" aria-label={label} title={label}></span>
