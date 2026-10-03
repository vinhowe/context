<script lang="ts">
  // One shortcut-hint style everywhere: a compact bordered key, tiny radius, no decoration.
  const { label, dim = false }: { label: string; dim?: boolean } = $props();
</script>

<kbd
  class="inline-block rounded-[3px] border px-[5px] py-px font-sans text-[11px] leading-[14px] {dim
    ? 'border-white/10 text-neutral-600'
    : 'border-white/15 text-neutral-400'}"
>
  {label}
</kbd>
