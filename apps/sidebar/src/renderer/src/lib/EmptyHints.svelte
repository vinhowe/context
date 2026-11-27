<script lang="ts">
  // What an empty log says (Outline.svelte): how to fill it, wherever it is.
  import { Copy } from "@context/dev-review";
  import { thisPane } from "./panes.svelte";
  import Keys from "./Keys.svelte";

  const { view, outline } = thisPane();
</script>

<div class="space-y-1 px-1.5 py-2 text-muted-foreground">
  {#if outline.found}
    <p class="flex gap-3">
      <span><Copy id="sidebar.empty.filter_none" /></span>
      <span><Keys keys="/" /> <Copy id="sidebar.empty.filter_change" /></span>
    </p>
  {:else if view.current}
    <p class="flex gap-3">
      <span><Keys keys="o" /> <Copy id="sidebar.empty.write" /></span>
      <span><Keys keys="N" /> <Copy id="sidebar.empty.sub_thread" /></span>
    </p>
  {:else if view.pins}
    <p class="flex items-center gap-1">
      <Copy id="sidebar.empty.pins_prefix" />
      <Keys keys="P" />
      <Copy id="sidebar.empty.pins_suffix" />
    </p>
  {:else if !view.over}
    <!-- (A day's, week's or month's thread not made yet: the first thing written makes it.) -->
    {#if view.kind === "past"}<p><Copy id="sidebar.empty.past_day" /></p>{:else}<p>
        <Keys keys="o" />
        <Copy id="sidebar.empty.write" />
      </p>{/if}
  {:else}
    <p><Copy id="sidebar.empty.no_threads" /></p>
    <p><Keys keys="Space" /> <Copy id="sidebar.empty.find_thread" /></p>
    <p><Keys keys="?" /> <Copy id="sidebar.empty.all_keys" /></p>
  {/if}
</div>
