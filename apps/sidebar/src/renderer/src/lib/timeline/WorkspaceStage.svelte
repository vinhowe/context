<script lang="ts">
  import { untrack } from "svelte";
  import { onResize } from "../resize";
  import { track } from "../track";
  import { findPaneById, listLeaves } from "./layout";
  import type { WorkspaceLayout } from "./types";
  import { useWorkspaceController } from "./workspace-controller.svelte";
  import WorkspacePane from "./WorkspacePane.svelte";
  import WorkspaceSplitNode from "./WorkspaceSplitNode.svelte";

  const {
    layout,
    overlayBlocking,
  }: {
    layout: WorkspaceLayout;
    overlayBlocking: boolean;
  } = $props();

  const ctrl = useWorkspaceController();
  let stageEl = $state<HTMLDivElement | null>(null);

  const leaves = $derived(listLeaves(layout.root));
  const zoomedLeaf = $derived(layout.zoomedPaneId ? findPaneById(layout.root, layout.zoomedPaneId) : null);

  // invariant-ignore: no-unreasoned-effect -- remeasures all browser pane slots whenever stage bounds change (sidebar toggle, window resize, narrow drawer)
  $effect(() => {
    const el = stageEl;
    if (!el) return;
    return onResize(el, () => ctrl.slotRegistry.remeasureAll());
  });

  // invariant-ignore: no-unreasoned-effect -- remeasures all browser pane slots whenever the pane tree or focus changes (split ratios, header moves, zoom)
  $effect(() => {
    track(layout);
    untrack(() => ctrl.slotRegistry.remeasureAll());
    const raf = requestAnimationFrame(() => ctrl.slotRegistry.remeasureAll());
    return () => cancelAnimationFrame(raf);
  });
</script>

<div bind:this={stageEl} class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" data-workspace-stage>
  {#if zoomedLeaf}
    {#key zoomedLeaf.id}
      <WorkspacePane pane={zoomedLeaf} focused={true} zoomed={true} paneCount={leaves.length} {overlayBlocking} />
    {/key}
  {:else}
    <WorkspaceSplitNode
      node={layout.root}
      focusedPaneId={layout.focusedPaneId}
      paneCount={leaves.length}
      {overlayBlocking}
    />
  {/if}
</div>
