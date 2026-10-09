<script lang="ts">
  // A line in the outline that isn't an entry (By area's quiet line, Today's task lines),
  // selected the way rows are: a muted background, and a bar at its left.
  import type { Snippet } from "svelte";

  const {
    selected,
    focused,
    entry,
    class: extra = "",
    children,
  }: { selected: boolean; focused: boolean; entry: string; class?: string; children: Snippet } = $props();
</script>

<!-- (data-entry: so the behavior record sees it selected, like any row.) -->
<div
  data-entry={entry}
  class="relative rounded-sm px-1.5 {extra} {selected ? (focused ? 'bg-muted' : 'bg-muted/50') : ''}"
>
  {#if selected}
    <div
      class="absolute top-1 bottom-1 left-0 w-0.5 rounded-full {focused ? 'bg-primary' : 'bg-muted-foreground/40'}"
    ></div>
  {/if}
  {@render children()}
</div>
