<script>
  // Declarative replacement for the rtsIcon() HTML-string helper: an SVG <use> into the sprite sheet.
  export let name;
  export let cls = '';
</script>

<svg class="rts-icon {cls}" aria-hidden="true"><use href="#rts-{name}"></use></svg>
