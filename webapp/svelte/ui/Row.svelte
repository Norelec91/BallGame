<script>
  // Declarative replacement for the row(label, value) HTML helper. The value goes in the default slot
  // so callers compose <Icon>/<BallSwatch>/text instead of building an HTML string.
  export let label;
</script>

<div class="row"><span class="label">{label}</span><span class="value"><slot /></span></div>
