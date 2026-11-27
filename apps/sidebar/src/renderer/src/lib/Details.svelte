<script lang="ts">
  // A row's details, at its right: a plan row's (its length, its time, a limit filling) read at a
  // glance (`strong`); others, as quiet as the row's other notes. A warning is amber.
  import type { Detail } from "./plantext";

  const { list, strong }: { list: Detail[]; strong: boolean } = $props();
</script>

{#each list as d, i (i)}
  <span
    class="text-[0.625rem] {d.warn
      ? 'text-amber-600 dark:text-amber-400'
      : strong
        ? 'font-medium text-foreground/85'
        : ''}"
    title={d.title}
  >
    {d.text}
  </span>
{/each}
