<script lang="ts">
  import { untrack } from "svelte";
  import { agentsLayout, MainTopbar } from "@context/agents";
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
  const singlePaneOwnsTopbar = $derived.by<boolean>(() => {
    if (zoomedLeaf || leaves.length !== 1) return false;
    const kind = leaves[0]?.surface.kind;
    return kind === "agent" || kind === "terminal" || kind === "browser";
  });
  const showStageTopbar = $derived<boolean>(agentsLayout.mainHasLeadingChrome && !singlePaneOwnsTopbar);

  // invariant-ignore: no-unreasoned-effect -- remeasures all browser pane slots whenever stage bounds change (sidebar toggle, window resize, narrow drawer)
  $effect(() => {
    const el = stageEl;
    if (!el) return;
    return onResize(el, () => ctx.slotRegistry.remeasureAll());
  });

  // invariant-ignore: no-unreasoned-effect -- remeasures all browser pane slots whenever the pane tree or focus changes (split ratios, header moves, zoom)
  $effect(() => {
    track(layout);
    track(showStageTopbar);
    untrack(() => ctx.slotRegistry.remeasureAll());
    const raf = requestAnimationFrame(() => ctx.slotRegistry.remeasureAll());
    return () => cancelAnimationFrame(raf);
  });
</script>

<div bind:this={stageEl} class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" data-workspace-stage>
  {#if showStageTopbar}
    <MainTopbar />
  {/if}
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
