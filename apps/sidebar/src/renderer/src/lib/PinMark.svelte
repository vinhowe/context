<script lang="ts">
  // On a row, that its entry is pinned. In the log, the entry the pinned strip holds up says so
  // in words (the strip's card is the strong one, so this row is plain); a pin's own row (the pins
  // view, Pins due) has just the icon. Amber when the pin is due.
  import { Badge } from "$lib/components/ui/badge";
  import Pin from "@lucide/svelte/icons/pin";

  const { pinned, original }: { pinned: { due: boolean; title: string }; original: boolean } = $props();
  const tone = $derived(pinned.due ? "text-amber-600 dark:text-amber-400" : "");
</script>

{#if original}
  <Badge variant="outline" class="h-4 gap-0.5 rounded-sm px-1 font-normal {tone}" title={pinned.title}
    ><Pin class="size-2.5" />pinned</Badge
  >
{:else}
  <span title={pinned.title}><Pin class="size-3 {tone}" /></span>
{/if}
