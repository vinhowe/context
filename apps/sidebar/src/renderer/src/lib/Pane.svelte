<script lang="ts">
  // One pane (panes.svelte.ts): its header, notes, filter and log, each drawn from the pane's own
  // view and outline. A click in it gives it the keyboard first.
  import FilterBar from "./FilterBar.svelte";
  import Header from "./Header.svelte";
  import Outline from "./Outline.svelte";
  import ThreadNotes from "./ThreadNotes.svelte";
  import { untrack } from "svelte";
  import { clickInto, givePane, type Pane } from "./panes.svelte";

  const props: { pane: Pane; last: boolean } = $props();
  // (Each pane is drawn by its own component, keyed by the pane: it never changes under it.)
  givePane(untrack(() => props.pane));
</script>

<div
  class="flex min-h-0 flex-1 flex-col {props.last ? '' : 'border-b border-sidebar-border'}"
  onmousedowncapture={() => clickInto(props.pane)}
>
  <Header />
  <ThreadNotes />
  <FilterBar />
  <Outline />
</div>
