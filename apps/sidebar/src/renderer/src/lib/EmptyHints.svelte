<script lang="ts">
  // What an empty log says (Outline.svelte): how to fill it, wherever it is.
  import { thisPane } from "./panes.svelte";
  import Keys from "./Keys.svelte";

  const { view, outline } = thisPane();
</script>

<div class="space-y-1 px-1.5 py-2 text-muted-foreground">
  {#if outline.found}
    <p class="flex gap-3"><span>Nothing matches the filter</span><span><Keys keys="/" /> change it</span></p>
  {:else if view.current}
    <p class="flex gap-3"><span><Keys keys="o" /> write</span><span><Keys keys="N" /> sub-thread</span></p>
  {:else if view.pins}
    <p class="flex items-center gap-1">Nothing pinned yet: <Keys keys="P" /> on an entry in a thread</p>
  {:else if !view.over}
    <!-- (A day's, week's or month's thread not made yet: the first thing written makes it.) -->
    {#if view.kind === "past"}<p>Nothing planned or tracked that day</p>{:else}<p><Keys keys="o" /> write</p>{/if}
  {:else}
    <p>No threads yet.</p>
    <p><Keys keys="Space" /> find or create a thread</p>
    <p><Keys keys="?" /> all keys</p>
  {/if}
</div>
