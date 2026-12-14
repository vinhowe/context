<script lang="ts">
  import { Copy, copyText, getCopyStore } from "@context/dev-review";
  import { Icon } from "@context/ui";
  import { CANVAS_Z } from "#lib/canvas-layers";
  import {
    authorHueColor,
    authorInitials,
    type CommentPinCluster,
    type DraftCommentPin,
    formatRelativeTime,
  } from "#lib/comments";

  interface Props {
    clusters: readonly CommentPinCluster[];
    activeThreadId: string | null;
    draftPin: DraftCommentPin | null;
    readOnly: boolean;
    commentsVisible: boolean;
    onSelectCluster: (cluster: CommentPinCluster) => void;
    onMoveAnchor: (nodeId: string, screenX: number, screenY: number) => void;
  }

  const { clusters, activeThreadId, draftPin, readOnly, commentsVisible, onSelectCluster, onMoveAnchor }: Props =
    $props();

  const copyStore = getCopyStore();
  const justNowLabel = $derived(copyText(copyStore, "comments.just_now").text);

  let hoveredId = $state<string | null>(null);
  let dragState = $state<{
    nodeId: string;
    pointerId: number;
    startX: number;
    startY: number;
    currentX: number;
    currentY: number;
    moved: boolean;
  } | null>(null);

  function pinCoords(cluster: CommentPinCluster): { x: number; y: number; dragging: boolean } {
    if (dragState?.nodeId === cluster.id && dragState.moved) {
      return { x: dragState.currentX, y: dragState.currentY, dragging: true };
    }
    return { x: cluster.screen_x, y: cluster.screen_y, dragging: false };
  }

  function handlePinPointerDown(e: PointerEvent, cluster: CommentPinCluster): void {
    if (e.button !== 0) return;
    e.stopPropagation();
    if (readOnly || cluster.count > 1) {
      onSelectCluster(cluster);
      return;
    }
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);
    dragState = {
      nodeId: cluster.id,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      currentX: cluster.screen_x,
      currentY: cluster.screen_y,
      moved: false,
    };
  }

  function handlePinPointerMove(e: PointerEvent, cluster: CommentPinCluster): void {
    if (dragState?.nodeId !== cluster.id || dragState.pointerId !== e.pointerId) return;
    e.stopPropagation();
    const dx = e.clientX - dragState.startX;
    const dy = e.clientY - dragState.startY;
    const moved = dragState.moved || Math.hypot(dx, dy) > 5;
    dragState = {
      ...dragState,
      moved,
      currentX: cluster.screen_x + dx,
      currentY: cluster.screen_y + dy,
    };
  }

  function handlePinPointerUp(e: PointerEvent, cluster: CommentPinCluster): void {
    if (dragState?.nodeId !== cluster.id || dragState.pointerId !== e.pointerId) return;
    e.stopPropagation();
    const finished = dragState;
    dragState = null;
    if (finished.moved) {
      onMoveAnchor(cluster.id, finished.currentX, finished.currentY);
    } else {
      onSelectCluster(cluster);
    }
  }

  function handlePinPointerCancel(e: PointerEvent, cluster: CommentPinCluster): void {
    if (dragState?.nodeId === cluster.id && dragState.pointerId === e.pointerId) {
      dragState = null;
    }
  }
</script>

<div
  data-comment-pin-layer
  class="pointer-events-none absolute inset-0 overflow-hidden"
  style:z-index={CANVAS_Z.comments}
>
  {#if commentsVisible}
    {#each clusters as cluster (cluster.id)}
      {@const pos = pinCoords(cluster)}
      {@const isActive = activeThreadId !== null && cluster.thread_ids.includes(activeThreadId)}
      {@const showPeek = hoveredId === cluster.id && !isActive && !pos.dragging && cluster.count === 1}
      <div
        class="pointer-events-auto absolute"
        style:left="{pos.x}px"
        style:top="{pos.y}px"
        style:transform="translate(0, -100%)"
      >
        <button
          type="button"
          data-comment-pin={cluster.id}
          data-comment-cluster={cluster.count > 1 ? String(cluster.count) : undefined}
          data-comment-resolved={cluster.resolved ? "true" : undefined}
          aria-label={cluster.count > 1
            ? copyText(copyStore, "comments.cluster_count", { params: { count: cluster.count } }).text
            : `${cluster.author_name}: ${cluster.preview}`}
          class="group relative flex h-8 min-w-8 items-center justify-center rounded-full rounded-bl-xs border-2 px-1 shadow-md transition-transform duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring {isActive
            ? 'scale-110 border-foreground bg-popover text-popover-foreground ring-2 ring-foreground/20'
            : cluster.resolved
              ? 'border-background/90 bg-popover/90 text-muted-foreground opacity-65 hover:scale-105 hover:opacity-100'
              : 'border-background/95 bg-popover text-popover-foreground hover:scale-105'} {pos.dragging
            ? 'scale-110 cursor-grabbing shadow-lg'
            : 'cursor-pointer'}"
          onpointerdown={(e) => handlePinPointerDown(e, cluster)}
          onpointermove={(e) => handlePinPointerMove(e, cluster)}
          onpointerup={(e) => handlePinPointerUp(e, cluster)}
          onpointercancel={(e) => handlePinPointerCancel(e, cluster)}
          onpointerenter={() => (hoveredId = cluster.id)}
          onpointerleave={() => {
            if (hoveredId === cluster.id) hoveredId = null;
          }}
          onclick={(e) => e.stopPropagation()}
        >
          {#if cluster.count > 1}
            <span class="px-1.5 text-xs font-semibold tabular-nums">{cluster.count}</span>
          {:else}
            <span
              class="flex size-5.5 items-center justify-center rounded-full text-3xs font-semibold tracking-tight text-white"
              style:background={authorHueColor(cluster.author_hue)}
            >
              {#if cluster.resolved}
                <Icon name="check" class="size-3" />
              {:else}
                {authorInitials(cluster.author_name)}
              {/if}
            </span>
            {#if cluster.reply_count > 0}
              <span class="pr-1 pl-1 text-2xs font-medium tabular-nums text-muted-foreground">
                +{cluster.reply_count}
              </span>
            {/if}
          {/if}
        </button>

        {#if showPeek}
          <div
            data-comment-peek
            class="surface-pod pointer-events-none absolute bottom-full left-0 mb-2 w-60 rounded-[var(--radius-pod)] px-3 py-2 text-left text-xs text-popover-foreground"
          >
            <div class="flex items-center justify-between gap-2">
              <span class="truncate font-semibold text-foreground">{cluster.author_name}</span>
              <span class="shrink-0 text-2xs text-muted-foreground">
                {formatRelativeTime(cluster.created_at_ms, Date.now(), justNowLabel)}
              </span>
            </div>
            {#if cluster.preview}
              <p class="mt-0.5 line-clamp-2 text-xs leading-snug text-muted-foreground">{cluster.preview}</p>
            {/if}
            {#if cluster.reply_count > 0}
              <div class="mt-1 text-2xs font-medium text-muted-foreground">
                {#if cluster.reply_count === 1}
                  <Copy id="comments.replies_one" />
                {:else}
                  <Copy id="comments.replies_many" params={{ count: cluster.reply_count }} />
                {/if}
              </div>
            {/if}
          </div>
        {/if}
      </div>
    {/each}
  {/if}

  {#if draftPin}
    <div
      data-comment-draft-pin
      class="pointer-events-none absolute"
      style:left="{draftPin.screenX}px"
      style:top="{draftPin.screenY}px"
      style:transform="translate(0, -100%)"
    >
      <div
        class="flex size-8 items-center justify-center rounded-full rounded-bl-xs border-2 border-background bg-foreground text-background shadow-md ring-4 ring-foreground/15"
      >
        <Icon name="message-square" class="size-3.5" />
      </div>
    </div>
  {/if}
</div>
