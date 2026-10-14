<script lang="ts">
  // A pane: its name in the sidebar's small heading, then what's in it, scrolling on its own.
  import type { Snippet } from "svelte";

  const { name, children, end }: { name: string; children: Snippet; end?: Snippet } = $props();
</script>

<section class="flex min-h-0 flex-1 basis-0 flex-col border-b border-border last:border-b-0">
  <div class="flex items-center gap-1 px-2 pt-1.5 pb-0.5 text-[0.625rem] font-medium text-foreground/70">{name}</div>
  <div class="min-h-0 flex-1 overflow-y-auto px-0.5 pb-1">{@render children()}</div>
  {#if end}{@render end()}{/if}
</section>
