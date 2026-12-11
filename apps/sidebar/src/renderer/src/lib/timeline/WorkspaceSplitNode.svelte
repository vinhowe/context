<script lang="ts">
  import { cn } from "@context/ui";
  import { copyPlain } from "../copy";
  import WorkspaceSplitNode from "./WorkspaceSplitNode.svelte";
  import WorkspacePane from "./WorkspacePane.svelte";
  import type { WorkspaceStageContext } from "./stage-context";
  import type { PaneNode } from "./types";

  const {
    node,
    focusedPaneId,
    paneCount,
    overlayBlocking,
    ctx,
  }: {
    node: PaneNode | undefined;
    focusedPaneId: string;
    paneCount: number;
    overlayBlocking: boolean;
    ctx: WorkspaceStageContext;
  } = $props();

  let containerEl = $state<HTMLDivElement | null>(null);
  let dragging = $state(false);

  function startDrag(event: PointerEvent): void {
    if (event.button !== 0 || node?.kind !== "split" || !containerEl) return;
    event.preventDefault();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    dragging = true;
    ctx.onSplitDraggingChange(true);
  }

  function moveDrag(event: PointerEvent): void {
    if (!dragging || node?.kind !== "split" || !containerEl) return;
    const rect = containerEl.getBoundingClientRect();
    const ratio =
      node.axis === "row"
        ? (event.clientX - rect.left) / Math.max(1, rect.width)
        : (event.clientY - rect.top) / Math.max(1, rect.height);
    ctx.timeline.resizeSplit(node.id, ratio);
  }

  function endDrag(event: PointerEvent): void {
    if (!dragging) return;
    const el = event.currentTarget as HTMLElement;
    if (el.hasPointerCapture(event.pointerId)) el.releasePointerCapture(event.pointerId);
    dragging = false;
    ctx.onSplitDraggingChange(false);
  }

  // invariant-ignore: no-unreasoned-effect -- guarantees split-drag z-order override never leaks if the split unmounts mid-drag
  $effect(() => {
    return () => {
      if (dragging) ctx.onSplitDraggingChange(false);
    };
  });

  const leafNode = $derived(node?.kind === "leaf" ? node : undefined);
  const splitNode = $derived(node?.kind === "split" ? node : undefined);
  const splitFirst = $derived(splitNode?.first);
  const splitSecond = $derived(splitNode?.second);
</script>

{#if leafNode}
  {#key leafNode.id}
    <WorkspacePane
      pane={leafNode}
      focused={leafNode.id === focusedPaneId}
      zoomed={false}
      {paneCount}
      {overlayBlocking}
      {ctx}
    />
  {/key}
{:else if splitNode}
  {@const isRow = splitNode.axis === "row"}
  <div
    bind:this={containerEl}
    class={cn("flex min-h-0 min-w-0 flex-1 overflow-hidden", isRow ? "flex-row" : "flex-col")}
    data-workspace-split={splitNode.id}
    data-split-axis={splitNode.axis}
  >
    <div class="flex min-h-0 min-w-0 overflow-hidden" style={`flex: ${splitNode.ratio} 1 0%;`}>
      <WorkspaceSplitNode node={splitFirst} {focusedPaneId} {paneCount} {overlayBlocking} {ctx} />
    </div>
    <div
      role="separator"
      aria-orientation={isRow ? "vertical" : "horizontal"}
      aria-label={copyPlain("browser.multiplex.resize_split")}
      class={cn(
        "group relative z-20 flex shrink-0 items-center justify-center bg-border/80 select-none transition-colors hover:bg-ring/60",
        isRow ? "w-1 cursor-col-resize" : "h-1 cursor-row-resize",
        dragging && "bg-ring",
      )}
      onpointerdown={startDrag}
      onpointermove={moveDrag}
      onpointerup={endDrag}
      onpointercancel={endDrag}
      onlostpointercapture={endDrag}
    ></div>
    <div class="flex min-h-0 min-w-0 overflow-hidden" style={`flex: ${1 - splitNode.ratio} 1 0%;`}>
      <WorkspaceSplitNode node={splitSecond} {focusedPaneId} {paneCount} {overlayBlocking} {ctx} />
    </div>
  </div>
{/if}
