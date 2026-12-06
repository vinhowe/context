<script lang="ts">
  // On a row, that its entry is pinned. In the log, the entry the pinned strip holds up says so
  // in words (and its row has a thick border, as its card does); a pin's own row (the pins view,
  // Pins due) has just the icon. Amber when the pin is due.
  import { Copy } from "@context/dev-review";
  import { Badge, Icon, Tooltip } from "@context/ui";

  const { pinned, original }: { pinned: { due: boolean; title: string }; original: boolean } = $props();
  const tone = $derived(pinned.due ? "text-warning" : "");
</script>

{#if original}
  <Tooltip label={pinned.title} side="top">
    <Badge variant="outline" size="xs" class="font-normal {tone}">
      <Icon name="pin" class="size-2.5" /><Copy id="sidebar.pin.badge" />
    </Badge>
  </Tooltip>
{:else}
  <Tooltip label={pinned.title} side="top">
    <span><Icon name="pin" class="size-3 {tone}" /></span>
  </Tooltip>
{/if}
