<script lang="ts">
  import { PaletteDialog } from "@context/agents";
  import { Copy } from "@context/dev-review";
  import { Icon, Kbd, cn } from "@context/ui";
  import type { BrowserTabSummary } from "$shared/browser-ipc";
  import { copyPlain } from "../copy";
  import { resolveDisplayTitle } from "./titles";
  import { isTaskPrivate, taskDisplayLabel, taskDotClass, type TimelineTask } from "./types";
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

<PaletteDialog
  {selectedIndex}
  backdropClass="items-center bg-background/40"
  surfaceClass="max-h-[60vh] w-[min(34rem,90vw)]"
  headerClass="h-9 justify-between gap-2"
  role="dialog"
  aria-modal="true"
  aria-label={copyPlain("browser.timeline.mru_tasks_title")}
  tabindex={-1}
  data-modal-dialog="true"
  data-task-mru-switcher
  onClose={onCancel}
>
  {#snippet header()}
    <span class="flex items-center gap-1.5 text-xs font-medium text-foreground">
      <Icon name="clock" class="size-3.5 text-muted-foreground" />
      <Copy id="browser.timeline.mru_tasks_title" />
    </span>
    <span class="text-2xs text-muted-foreground">
      <Copy id="browser.timeline.mru_tasks_release" />
    </span>
  {/snippet}

  {#each tasks as task, idx (task.id)}
    {@const tabs = previewTabs(task)}
    {@const terminalCount = (task.terminals ?? []).length}
    {@const isCurrent = task.id === activeTaskId}
    {@const isPrivate = isTaskPrivate(task)}
    {@const hiddenPrivate = isPrivate && !isCurrent}
    {@const displayName = taskDisplayLabel(task, isCurrent)}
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
      <span
        class={cn(
          "size-2.5 shrink-0 rounded-full",
          isPrivate
            ? isCurrent
              ? "border-[1.5px] border-foreground bg-transparent"
              : "border-[1.5px] border-muted-foreground/70 bg-transparent"
            : taskDotClass(task.color),
        )}
      ></span>
      <span class="flex min-w-0 flex-1 flex-col gap-0.5">
        <span class="flex items-center gap-1.5">
          <span class="truncate font-medium text-foreground">{displayName}</span>
          {#if isCurrent}
            <span class="shrink-0 text-3xs font-medium text-primary">
              <Copy id="browser.timeline.current_badge" />
            </span>
          {/if}
        </span>
        {#if !hiddenPrivate}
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
            {#if terminalCount > 0}
              <span class="inline-flex shrink-0 items-center gap-1 tabular-nums">
                <Icon name="terminal" class="size-3" />
                <span>{terminalCount}</span>
              </span>
            {/if}
          </span>
        {/if}
      </span>
      <span class="flex shrink-0 items-center gap-1 text-2xs text-muted-foreground tabular-nums">
        {#if !hiddenPrivate && tabs.length > 0}
          <span class="rounded-sm bg-muted px-1.5 py-0.5">{tabs.length}</span>
        {/if}
      </span>
    </button>
  {/each}

  {#snippet footer()}
    <span class="flex items-center gap-1">
      <Kbd>Ctrl+Tab</Kbd><Kbd>Ctrl+J</Kbd><Kbd>Ctrl+K</Kbd>
      <Copy id="browser.timeline.mru_cycle" />
    </span>
    <span class="ml-auto flex items-center gap-1">
      <Kbd>Esc</Kbd>
      <Copy id="browser.timeline.mru_cancel" />
    </span>
  {/snippet}
</PaletteDialog>
