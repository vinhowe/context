<script lang="ts">
  // A row's details, at its right: a plan row's (its length, its time, a limit filling) read at a
  // glance (`strong`); others, as quiet as the row's other notes. A warning is amber.
  import { Tooltip } from "@context/ui";
  import type { Detail } from "./plantext";

  const { list, strong }: { list: Detail[]; strong: boolean } = $props();
</script>

{#each list as d, i (i)}
  <Tooltip label={d.title} disabled={!d.title} side="top">
    <span class="text-3xs {d.warn ? 'text-warning' : strong ? 'font-medium text-foreground/85' : ''}">
      {d.text}
    </span>
  </Tooltip>
{/each}
