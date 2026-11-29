<script lang="ts">
  // A line in the outline that isn't an entry (a section's heading, glance's), selected the way rows
  // are: a muted background (and, where it has one, its bullet marked: Bullet.svelte).
  import type { Snippet } from "svelte";
  import { rowTint } from "./stance";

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
  data-selected={selected || undefined}
  class="relative rounded-sm pr-1.5 pl-0.5 {extra} {rowTint(undefined, selected, focused)}"
>
  {@render children()}
</div>
