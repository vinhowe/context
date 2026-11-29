<script lang="ts">
  // One pane (panes.svelte.ts): its header, notes, filter and log, each drawn from the pane's own
  // view and outline. A click in it gives it the keyboard first.
  import FilterBar from "./FilterBar.svelte";
  import Header from "./Header.svelte";
  import Outline from "./Outline.svelte";
  import ThreadNotes from "./ThreadNotes.svelte";
  import { untrack } from "svelte";
  import { clickInto, givePane, type Pane } from "./panes.svelte";

  /** `width`: side by side (wide), each this wide; `horizontal`: side by side filling available width; none: stacked. */
  const props: { pane: Pane; last: boolean; width?: number | undefined; horizontal?: boolean | undefined } = $props();
  // (Each pane is drawn by its own component, keyed by the pane: it never changes under it.)
  givePane(untrack(() => props.pane));
</script>

<div
  style:width={props.width ? `${String(props.width)}px` : undefined}
  class="flex min-h-0 min-w-0 flex-col {props.width ? 'shrink-0' : 'flex-1'} {props.last
    ? ''
    : props.width || props.horizontal
      ? 'border-r border-sidebar-border'
      : 'border-b border-sidebar-border'}"
  onmousedowncapture={() => clickInto(props.pane)}
>
  <Header />
  <ThreadNotes />
  <FilterBar />
  <Outline />
</div>
