<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Button, Icon, cn } from "@context/ui";
  import type { Id } from "$shared/model";
  import { copyPlain } from "../copy";
  import EmbeddedOutliner from "../EmbeddedOutliner.svelte";
  import { taskDotClass, type TimelineTask } from "./types";

  const {
    width,
    activeTask,
    selectedThreadId,
    targetThread,
    onSelectThread,
    onCreateNotesForTask,
    onResize,
    onClose,
  }: {
    width: number;
    activeTask: TimelineTask | null;
    selectedThreadId: string | null;
    targetThread: { id: Id; seq: number } | null;
    onSelectThread: (threadId: string) => void;
    onCreateNotesForTask: (task: TimelineTask) => void;
    onResize: (width: number) => void;
    onClose: () => void;
  } = $props();

  let dragging = $state(false);
  let dragStartX = 0;
  let dragStartWidth = 0;

  function startDrag(event: PointerEvent): void {
    if (event.button !== 0) return;
    event.preventDefault();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    dragging = true;
    dragStartX = event.clientX;
    dragStartWidth = width;
  }

  function moveDrag(event: PointerEvent): void {
    if (!dragging) return;
    onResize(dragStartWidth + (dragStartX - event.clientX));
  }

  function endDrag(event: PointerEvent): void {
    if (!dragging) return;
    const el = event.currentTarget as HTMLElement;
    if (el.hasPointerCapture(event.pointerId)) el.releasePointerCapture(event.pointerId);
    dragging = false;
  }
</script>

<aside
  class="relative flex h-full shrink-0 flex-col border-l border-sidebar-border bg-sidebar text-sidebar-foreground"
  style={`width: ${width}px;`}
  data-task-outliner-dock
  data-modal-dialog={dragging ? "" : undefined}
>
  <div
    role="separator"
    aria-orientation="vertical"
    aria-label={copyPlain("browser.timeline.resize_outliner")}
    class="group absolute inset-y-0 -left-1 z-20 flex w-2 cursor-col-resize items-stretch justify-center select-none"
    onpointerdown={startDrag}
    onpointermove={moveDrag}
    onpointerup={endDrag}
    onpointercancel={endDrag}
  >
    <div class={cn("h-full w-px transition-colors", dragging ? "bg-ring" : "bg-transparent group-hover:bg-ring")}></div>
  </div>

  <header
    class="drag-region flex h-(--topbar-height) shrink-0 items-center justify-between gap-2 border-b border-sidebar-border px-2.5"
  >
    <div class="flex min-w-0 items-center gap-1.5 text-xs font-medium">
      {#if activeTask}
        <span class={cn("size-2 shrink-0 rounded-full", taskDotClass(activeTask.color))}></span>
        <span class="truncate">{activeTask.name}</span>
      {:else}
        <Icon name="list-tree" class="size-3.5 shrink-0 text-muted-foreground" />
        <span class="truncate"><Copy id="browser.timeline.outliner_pane" /></span>
      {/if}
    </div>
    <div class="flex shrink-0 items-center gap-0.5" data-no-drag>
      <Button
        variant="ghost"
        size="icon-xs"
        tabindex={-1}
        aria-label={copyPlain("browser.timeline.close_outliner_pane")}
        class="text-muted-foreground"
        onclick={onClose}
      >
        <Icon name="x" class="size-3.5" />
      </Button>
    </div>
  </header>

  {#if activeTask && activeTask.outlinerThreads.length > 0}
    <div class="flex shrink-0 flex-wrap items-center gap-1 border-b border-sidebar-border px-2 py-1.5">
      {#each activeTask.outlinerThreads as thread (thread.threadId)}
        {@const current = selectedThreadId === thread.threadId}
        <button
          type="button"
          tabindex={-1}
          class={cn(
            "inline-flex h-5 max-w-full items-center gap-1 rounded-control px-1.5 text-2xs transition-colors",
            current
              ? "bg-secondary font-medium text-secondary-foreground"
              : "text-muted-foreground hover:bg-sidebar-accent hover:text-foreground",
          )}
          onclick={() => onSelectThread(thread.threadId)}
        >
          <Icon name="list-tree" class="size-2.5 shrink-0" />
          <span class="truncate">{thread.title}</span>
        </button>
      {/each}
    </div>
  {:else if activeTask}
    <div class="flex shrink-0 items-center justify-between gap-2 border-b border-sidebar-border px-2.5 py-1.5">
      <span class="truncate text-2xs text-muted-foreground">
        <Copy id="browser.timeline.no_task_notes" />
      </span>
      <Button
        variant="outline"
        size="sm"
        tabindex={-1}
        class="h-5 shrink-0 px-1.5 text-2xs"
        onclick={() => onCreateNotesForTask(activeTask)}
      >
        <Icon name="plus" class="size-2.5" />
        <span><Copy id="browser.timeline.create_task_notes" /></span>
      </Button>
    </div>
  {/if}

  <div class="flex min-h-0 flex-1 flex-col">
    <EmbeddedOutliner active={true} compact={true} autoFocus={false} {targetThread} />
  </div>
</aside>
