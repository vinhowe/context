<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { FloatingSurface, Icon, Kbd, cn } from "@context/ui";
  import type { BrowserTabSummary } from "$shared/browser-ipc";
  import { copyPlain } from "../copy";
  import { resolveDisplayTitle } from "./titles";
  import { taskDotClass, type TimelineTask } from "./types";
  import { outlinerWorkspaceKey } from "./workspace";

  const {
    tasks,
    selectedIndex,
    activeTaskId,
    liveTabsByUid,
    liveTitlesByKey,
    onHover,
    onCommit,
    onCancel,
  }: {
    tasks: readonly TimelineTask[];
    selectedIndex: number;
    activeTaskId: string | null;
    liveTabsByUid: ReadonlyMap<string, BrowserTabSummary>;
    liveTitlesByKey: ReadonlyMap<string, string>;
    onHover: (index: number) => void;
    onCommit: (task: TimelineTask) => void;
    onCancel: () => void;
  } = $props();

  function previewTabs(task: TimelineTask): BrowserTabSummary[] {
    return task.tabUids.map((uid) => liveTabsByUid.get(uid)).filter((t): t is BrowserTabSummary => t !== undefined);
  }
</script>

<div
  class="fixed inset-0 z-50 flex items-center justify-center bg-background/40 outline-none"
  role="dialog"
  aria-modal="true"
  aria-label={copyPlain("browser.timeline.mru_tasks_title")}
  tabindex={-1}
  data-modal-dialog="true"
  data-task-mru-switcher
  onpointerdown={(event) => {
    if (event.target === event.currentTarget) onCancel();
  }}
>
  <FloatingSurface kind="palette" class="flex h-fit max-h-[60vh] w-[min(34rem,90vw)] flex-col">
    <div class="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-pod-border px-3">
      <span class="flex items-center gap-1.5 text-xs font-medium text-foreground">
        <Icon name="clock" class="size-3.5 text-muted-foreground" />
        <Copy id="browser.timeline.mru_tasks_title" />
      </span>
      <span class="text-2xs text-muted-foreground">
        <Copy id="browser.timeline.mru_tasks_release" />
      </span>
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto p-1" role="listbox">
      {#each tasks as task, idx (task.id)}
        {@const tabs = previewTabs(task)}
        {@const isCurrent = task.id === activeTaskId}
        <button
          type="button"
          role="option"
          aria-selected={idx === selectedIndex}
          tabindex={-1}
          data-index={idx}
          class="flex w-full items-center gap-2.5 rounded-control px-2.5 py-2 text-left text-xs transition-colors hover:bg-pod-hover aria-selected:bg-pod-hover aria-selected:text-foreground"
          onpointermove={() => onHover(idx)}
          onclick={() => onCommit(task)}
        >
          <span class={cn("size-2.5 shrink-0 rounded-full", taskDotClass(task.color))}></span>
          <span class="flex min-w-0 flex-1 flex-col gap-0.5">
            <span class="flex items-center gap-1.5">
              <span class="truncate font-medium text-foreground">{task.name}</span>
              {#if isCurrent}
                <span class="shrink-0 text-3xs font-medium text-primary">
                  <Copy id="browser.timeline.current_badge" />
                </span>
              {/if}
            </span>
            <span class="flex items-center gap-2 truncate text-2xs text-muted-foreground">
              {#if tabs.length > 0}
                <span class="inline-flex min-w-0 items-center gap-1 truncate">
                  <Icon name="globe" class="size-3 shrink-0" />
                  <span class="truncate">
                    {tabs
                      .slice(0, 2)
                      .map((t) => t.title || t.url)
                      .join(", ")}
                  </span>
                </span>
              {/if}
              {#if task.outlinerThreads[0]}
                {@const firstNote = task.outlinerThreads[0]}
                <span class="inline-flex shrink-0 items-center gap-1">
                  <Icon name="list-tree" class="size-3" />
                  <span class="max-w-28 truncate">
                    {resolveDisplayTitle(
                      liveTitlesByKey.get(outlinerWorkspaceKey(firstNote.threadId)),
                      firstNote.title,
                      "Note",
                    )}
                  </span>
                </span>
              {/if}
              {#if task.agentThreads.length > 0}
                <span class="inline-flex shrink-0 items-center gap-1 tabular-nums">
                  <Icon name="bot" class="size-3" />
                  <span>{task.agentThreads.length}</span>
                </span>
              {/if}
              {#if task.canvasBoards.length > 0}
                <span class="inline-flex shrink-0 items-center gap-1 tabular-nums">
                  <Icon name="pen" class="size-3" />
                  <span>{task.canvasBoards.length}</span>
                </span>
              {/if}
            </span>
          </span>
          <span class="flex shrink-0 items-center gap-1 text-2xs text-muted-foreground tabular-nums">
            {#if tabs.length > 0}
              <span class="rounded-sm bg-muted px-1.5 py-0.5">{tabs.length}</span>
            {/if}
          </span>
        </button>
      {/each}
    </div>

    <div class="flex h-7 shrink-0 items-center gap-3 border-t border-pod-border px-3 text-3xs text-muted-foreground">
      <span class="flex items-center gap-1">
        <Kbd>Ctrl+Tab</Kbd><Kbd>Ctrl+J</Kbd><Kbd>Ctrl+K</Kbd>
        <Copy id="browser.timeline.mru_cycle" />
      </span>
      <span class="ml-auto flex items-center gap-1">
        <Kbd>Esc</Kbd>
        <Copy id="browser.timeline.mru_cancel" />
      </span>
    </div>
  </FloatingSurface>
</div>
