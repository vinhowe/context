<script lang="ts">
  // A view's name in the header (glance, the threads view, the pins view, the log): a view gathers
  // entries and isn't a thread itself, so its name has a mark saying so and is the interface's own
  // (not something you wrote, so not in the text's font, and not editable). `detail`: how much is
  // in it, or which day; `plain` when that's generated whole (a date). The mark is centered on the
  // name's capitals (centered on the line it sat on the baseline, all its room above it).
  import type { Snippet } from "svelte";
  import { Copy } from "@context/dev-review";
  import ListFilter from "@lucide/svelte/icons/list-filter";
  import { copyPlain } from "./copy";

  const {
    name,
    detail,
    plain,
    detailSnippet,
  }: { name: string; detail?: string; plain?: boolean; detailSnippet?: Snippet } = $props();
</script>

<h1
  class="flex min-w-0 flex-1 items-center gap-1 font-medium text-muted-foreground"
  title={copyPlain("sidebar.view.title")}
>
  <ListFilter class="size-3 shrink-0 -translate-y-[0.5px]" /><Copy id={name} />
</h1>
{#if detailSnippet}<span class="mt-0.5 text-[0.625rem] text-muted-foreground/70 {plain ? 'font-plain' : ''}">
    {@render detailSnippet()}
  </span>{:else if detail}<span class="mt-0.5 text-[0.625rem] text-muted-foreground/70 {plain ? 'font-plain' : ''}">
    {detail}
  </span>{/if}
