<script lang="ts">
  // A view's name in the header (glance, the threads view, the pins view, the log): a view gathers
  // entries and isn't a thread itself, so its name has a mark saying so and is the interface's own
  // (not something you wrote, so not in the text's font, and not editable). `detail`: how much is
  // in it, or which day; `plain` when that's generated whole (a date). `kept`: the user kept the
  // name's words (copy review). The mark is centered on the name's capitals (centered on the line
  // it sat on the baseline, all its room above it).
  import ListFilter from "@lucide/svelte/icons/list-filter";

  const { name, detail, plain, kept }: { name: string; detail?: string; plain?: boolean; kept?: boolean } = $props();
</script>

<h1 class="flex min-w-0 flex-1 items-center gap-1 font-medium text-muted-foreground" title="A view, not a thread">
  <ListFilter class="size-3 shrink-0 -translate-y-[0.5px]" /><span data-copy={kept ? "kept" : undefined}>{name}</span>
</h1>
{#if detail}<span class="mt-0.5 text-[0.625rem] text-muted-foreground/70 {plain ? 'font-plain' : ''}">
    {detail}
  </span>{/if}
