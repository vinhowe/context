<script lang="ts">
  import { Icon } from "@context/ui";
  // A view's name in the header (glance, the threads view, the pins view, the log): rendered
  // inside the left FloatingBar pod (`h-7`) with `ui-trim` alignment and a 2.5D studio icon.
  import type { Snippet } from "svelte";
  import { Copy } from "@context/dev-review";
  import { copyPlain } from "./copy";

  const {
    name,
    detail,
    plain,
    detailSnippet,
  }: { name: string; detail?: string; plain?: boolean; detailSnippet?: Snippet } = $props();
</script>

<h1
  class="ui-trim flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground"
  title={copyPlain("sidebar.view.title")}
>
  <Icon name="list-filter" class="size-3.5 shrink-0 text-muted-foreground" />
  <span class="truncate"><Copy id={name} /></span>
</h1>
{#if detailSnippet}<span class="shrink-0 text-3xs text-muted-foreground {plain ? 'font-sans' : ''}">
    {@render detailSnippet()}
  </span>{:else if detail}<span class="shrink-0 text-3xs text-muted-foreground {plain ? 'font-sans' : ''}">
    {detail}
  </span>{/if}
