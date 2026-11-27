<script lang="ts">
  // On a row, that its entry is pinned. In the log, the entry the pinned strip holds up says so
  // in words (and its row has a thick border, as its card does); a pin's own row (the pins view,
  // Pins due) has just the icon. Amber when the pin is due.
  import { Copy } from "@context/dev-review";
  import { Badge } from "$lib/components/ui/badge";
  import Pin from "@lucide/svelte/icons/pin";

  const { pinned, original }: { pinned: { due: boolean; title: string }; original: boolean } = $props();
  const tone = $derived(pinned.due ? "text-amber-600 dark:text-amber-400" : "");
</script>

{#if original}
  <Badge variant="outline" class="h-4 gap-0.5 rounded-sm px-1 font-normal {tone}" title={pinned.title}>
    <Pin class="size-2.5" /><Copy id="sidebar.pin.badge" />
  </Badge>
{:else}
  <span title={pinned.title}><Pin class="size-3 {tone}" /></span>
{/if}
