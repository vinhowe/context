<script lang="ts">
  import { Icon, Tooltip } from "@context/ui";
  // On a row, that its entry is open in a writing window (writewindow.ts): edited there, not here.
  import { Copy } from "@context/dev-review";
  import { copyPlain } from "./copy";
  import { ui } from "./ui.svelte";

  const { id }: { id: string } = $props();
</script>

{#if ui.writing.includes(id)}
  <Tooltip label={copyPlain("sidebar.writing_mark.title")} side="top">
    <span class="flex items-center gap-0.5 rounded-sm bg-muted px-1 whitespace-nowrap">
      <Icon name="pen-line" class="size-2.5" /><Copy id="sidebar.writing_mark.badge" />
    </span>
  </Tooltip>
{/if}
