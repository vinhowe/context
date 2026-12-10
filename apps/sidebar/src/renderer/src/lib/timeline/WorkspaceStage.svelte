<script lang="ts">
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

  const leaves = $derived(listLeaves(layout.root));
  const zoomedLeaf = $derived(layout.zoomedPaneId ? findPaneById(layout.root, layout.zoomedPaneId) : null);
</script>

<div class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" data-workspace-stage>
  {#if zoomedLeaf}
    <WorkspacePane pane={zoomedLeaf} focused={true} zoomed={true} paneCount={leaves.length} {overlayBlocking} {ctx} />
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
