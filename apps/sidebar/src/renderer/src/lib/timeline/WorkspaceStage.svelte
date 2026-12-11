<script lang="ts">
  import { untrack } from "svelte";
  import { onResize } from "../resize";
  import { track } from "../track";
  import { findPaneById, listLeaves } from "./layout";
  import type { WorkspaceStageContext } from "./stage-context";
  import type { WorkspaceLayout } from "./types";
  import WorkspacePane from "./WorkspacePane.svelte";
  import WorkspaceSplitNode from "./WorkspaceSplitNode.svelte";

  const {
    layout,
    overlayBlocking,
    ctx,
  }: {
    layout: WorkspaceLayout;
    overlayBlocking: boolean;
    ctx: WorkspaceStageContext;
  } = $props();

  let stageEl = $state<HTMLDivElement | null>(null);

  const leaves = $derived(listLeaves(layout.root));
  const zoomedLeaf = $derived(layout.zoomedPaneId ? findPaneById(layout.root, layout.zoomedPaneId) : null);

  // invariant-ignore: no-unreasoned-effect -- remeasures all browser pane slots whenever stage bounds change (sidebar toggle, window resize, narrow drawer)
  $effect(() => {
    const el = stageEl;
    if (!el) return;
    return onResize(el, () => ctx.slotRegistry.remeasureAll());
  });

  // invariant-ignore: no-unreasoned-effect -- remeasures all browser pane slots whenever the pane tree or focus changes (split ratios, header moves, zoom)
  $effect(() => {
    track(layout);
    untrack(() => ctx.slotRegistry.remeasureAll());
    const raf = requestAnimationFrame(() => ctx.slotRegistry.remeasureAll());
    return () => cancelAnimationFrame(raf);
  });
</script>

<div
  bind:this={stageEl}
  tabindex="-1"
  class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden outline-none"
  data-workspace-stage
>
  {#if zoomedLeaf}
    {#key zoomedLeaf.id}
      <WorkspacePane pane={zoomedLeaf} focused={true} zoomed={true} paneCount={leaves.length} {overlayBlocking} {ctx} />
    {/key}
  {:else}
    <WorkspaceSplitNode
      node={layout.root}
      focusedPaneId={layout.focusedPaneId}
      paneCount={leaves.length}
      {overlayBlocking}
      {ctx}
    />
  {/if}
</div>
