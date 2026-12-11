<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Badge, Button, Icon, cn } from "@context/ui";
  import type { BrowserTabSummary } from "$shared/browser-ipc";
  import { copyPlain } from "../copy";
  import type { TaskDragController } from "./drag.svelte";
  import { formatClock, formatDuration } from "./model";
  import TimelineItemRow from "./TimelineItemRow.svelte";
  import {
    agentLinkKey,
    taskDotClass,
    taskRailClass,
    type MoveSurfaceRequest,
    type PaneSurface,
    type SessionFeedEntry,
    type TaskAgentLink,
    type TaskCanvasLink,
    type TaskLinkRef,
    type TaskOutlinerLink,
    type TaskTabSnapshot,
    type TimelineTask,
  } from "./types";
  import { agentWorkspaceKey, canvasWorkspaceKey, outlinerWorkspaceKey, tabWorkspaceKey } from "./workspace";

  const {
    entry,
    expanded,
    liveTabsByUid,
    focusedSurfaceKey,
    visibleSurfaceKeys,
    tasksForTab,
    tasksForOutliner,
    tasksForAgent,
    tasksForCanvas,
    onToggleExpand,
    onResumeTask,
    onPauseTask,
    onDeleteSession,
    onDeleteTask,
    onSelectTab,
    onRemoveTabFromTask,
    onAssignTab,
    onReopenSnapshot,
    onDismissSnapshot,
    onOpenOutliner,
    onUnlinkOutliner,
    onOpenAgent,
    onUnlinkAgent,
    onOpenCanvas,
    onUnlinkCanvas,
    onSplitSurface,
    onOpenLinkPicker,
    onNewTabInTask,
    drag,
    onMoveSurface,
  }: {
    entry: SessionFeedEntry;
    expanded: boolean;
    liveTabsByUid: ReadonlyMap<string, BrowserTabSummary>;
    focusedSurfaceKey: string | null;
    visibleSurfaceKeys: ReadonlySet<string>;
    tasksForTab: (uid: string) => readonly TimelineTask[];
    tasksForOutliner: (threadId: string) => readonly TimelineTask[];
    tasksForAgent: (envId: string, threadId: string) => readonly TimelineTask[];
    tasksForCanvas: (boardId: string) => readonly TimelineTask[];
    onToggleExpand: () => void;
    onResumeTask: () => void;
    onPauseTask: () => void;
    onDeleteSession: () => void;
    onDeleteTask: () => void;
    onSelectTab: (tab: BrowserTabSummary, split: boolean) => void;
    onRemoveTabFromTask: (tab: BrowserTabSummary, shared: boolean) => void;
    onAssignTab: (tab: BrowserTabSummary) => void;
    onReopenSnapshot: (snap: TaskTabSnapshot) => void;
    onDismissSnapshot: (url: string) => void;
    onOpenOutliner: (link: TaskOutlinerLink, split: boolean) => void;
    onUnlinkOutliner: (link: TaskOutlinerLink) => void;
    onOpenAgent: (link: TaskAgentLink, split: boolean) => void;
    onUnlinkAgent: (link: TaskAgentLink) => void;
    onOpenCanvas: (link: TaskCanvasLink, split: boolean) => void;
    onUnlinkCanvas: (link: TaskCanvasLink) => void;
    onSplitSurface: (surface: PaneSurface) => void;
    onOpenLinkPicker: (kind: "tabs" | "outliner" | "agents" | "canvas") => void;
    onNewTabInTask: () => void;
    drag: TaskDragController;
    onMoveSurface: (req: MoveSurfaceRequest) => void;
  } = $props();

  let showClosed = $state(false);
  const dropKey = $derived(`session:${entry.session.id}`);
  const dropOver = $derived(drag.overKey === dropKey);

  function startDrag(event: DragEvent, item: TaskLinkRef, label: string): void {
    drag.start(event, { item, fromTaskId: entry.task.id, label });
  }

  const liveTabs = $derived(
    entry.task.tabUids.map((uid) => liveTabsByUid.get(uid)).filter((t): t is BrowserTabSummary => t !== undefined),
  );
  const itemCount = $derived(
    liveTabs.length +
      entry.task.outlinerThreads.length +
      entry.task.agentThreads.length +
      entry.task.canvasBoards.length,
  );
</script>

{#if entry.gapAboveMs !== null}
  <div class="flex items-center gap-1.5 px-2 py-1 text-2xs text-muted-foreground/75">
    <span class="h-px flex-1 border-t border-dashed border-border"></span>
    <span class="tabular-nums">
      <Copy id="browser.timeline.idle_gap" params={{ duration: formatDuration(entry.gapAboveMs) }} />
    </span>
    <span class="h-px flex-1 border-t border-dashed border-border"></span>
  </div>
{/if}

<div
  role="region"
  aria-label={entry.task.name}
  class={cn(
    "rounded-control border transition-colors",
    dropOver
      ? "border-ring bg-sidebar-accent/70 ring-2 ring-ring/40"
      : entry.active
        ? "border-border bg-sidebar-accent/45"
        : "border-transparent hover:border-border/60",
  )}
  data-timeline-session={entry.session.id}
  ondragover={(e: DragEvent) => drag.dragOver(e, dropKey, entry.task.id)}
  ondragleave={(e: DragEvent) => drag.dragLeave(e, dropKey)}
  ondrop={(e: DragEvent) => drag.drop(e, entry.task.id, onMoveSurface)}
>
  <div class="group flex items-center gap-1 px-1.5 py-1">
    <button
      type="button"
      tabindex={-1}
      class="flex min-w-0 flex-1 items-center gap-1.5 text-left outline-none"
      onclick={onToggleExpand}
    >
      <span
        class={cn(
          "size-2 shrink-0 rounded-full",
          taskDotClass(entry.task.color),
          entry.active && "ring-2 ring-foreground/20",
        )}
      ></span>
      <span class="shrink-0 text-2xs text-muted-foreground tabular-nums">{formatClock(entry.session.startAt)}</span>
      <span
        class={cn(
          "min-w-0 flex-1 truncate text-xs",
          entry.active ? "font-medium text-foreground" : "text-sidebar-foreground",
        )}
      >
        {entry.task.name}
      </span>
    </button>

    {#if entry.active}
      <Badge variant="secondary" class="h-4 px-1 text-2xs tabular-nums">
        <Copy id="browser.timeline.now_badge" />
      </Badge>
    {:else}
      <span class="shrink-0 text-2xs text-muted-foreground tabular-nums group-hover:hidden">
        {formatDuration(entry.durationMs)}
      </span>
      <Button
        variant="ghost"
        size="icon-xs"
        tabindex={-1}
        aria-label={copyPlain("browser.timeline.resume_task")}
        class="hidden text-muted-foreground group-hover:inline-flex"
        onclick={(e: MouseEvent) => {
          e.stopPropagation();
          onResumeTask();
        }}
      >
        <Icon name="play" class="size-3" />
      </Button>
      <Button
        variant="ghost"
        size="icon-xs"
        tabindex={-1}
        aria-label={copyPlain("browser.timeline.delete_session")}
        class="hidden text-muted-foreground hover:text-destructive group-hover:inline-flex"
        onclick={(e: MouseEvent) => {
          e.stopPropagation();
          onDeleteSession();
        }}
      >
        <Icon name="trash" class="size-3" />
      </Button>
    {/if}

    <Button
      variant="ghost"
      size="icon-xs"
      tabindex={-1}
      aria-label={copyPlain(expanded ? "browser.timeline.collapse" : "browser.timeline.expand")}
      class="text-muted-foreground"
      onclick={onToggleExpand}
    >
      <Icon name={expanded ? "chevron-down" : "chevron-right"} class="size-3" />
    </Button>
  </div>

  {#if !expanded && itemCount > 0}
    <div class="flex flex-wrap items-center gap-1.5 pb-1.5 pl-5 pr-2 text-2xs text-muted-foreground tabular-nums">
      {#if liveTabs.length > 0}
        <span class="inline-flex items-center gap-0.5"><Icon name="globe" class="size-2.5" />{liveTabs.length}</span>
      {/if}
      {#if entry.task.agentThreads.length > 0}
        <span class="inline-flex items-center gap-0.5">
          <Icon name="bot" class="size-2.5" />{entry.task.agentThreads.length}
        </span>
      {/if}
      {#if entry.task.canvasBoards.length > 0}
        <span class="inline-flex items-center gap-0.5">
          <Icon name="pen" class="size-2.5" />{entry.task.canvasBoards.length}
        </span>
      {/if}
      {#if entry.task.outlinerThreads.length > 0}
        <span class="inline-flex items-center gap-0.5">
          <Icon name="list-tree" class="size-2.5" />{entry.task.outlinerThreads.length}
        </span>
      {/if}
      {#if entry.task.closedTabs.length > 0}
        <span><Copy id="browser.timeline.closed_count" params={{ count: entry.task.closedTabs.length }} /></span>
      {/if}
    </div>
  {/if}

  {#if expanded}
    <div class={cn("ml-2.5 flex flex-col gap-0.5 border-l pl-2 pb-1.5 pr-1", taskRailClass(entry.task.color))}>
      {#each entry.task.outlinerThreads as outliner (outliner.threadId)}
        {@const key = outlinerWorkspaceKey(outliner.threadId)}
        <TimelineItemRow
          title={outliner.title}
          selected={focusedSurfaceKey === key}
          visible={visibleSurfaceKeys.has(key)}
          otherTasks={tasksForOutliner(outliner.threadId).filter((t) => t.id !== entry.task.id)}
          removeLabel={copyPlain("browser.timeline.unlink_item")}
          onOpen={(e: MouseEvent) => onOpenOutliner(outliner, e.shiftKey)}
          onSplit={() => onSplitSurface({ kind: "outliner", threadId: outliner.threadId })}
          onRemove={() => onUnlinkOutliner(outliner)}
          onDragStart={(e: DragEvent) => startDrag(e, { kind: "outliner", ...outliner }, outliner.title)}
          onDragEnd={() => drag.clear()}
        >
          {#snippet leading()}<Icon name="list-tree" class="size-3 shrink-0 text-muted-foreground" />{/snippet}
        </TimelineItemRow>
      {/each}

      {#each entry.task.agentThreads as agent (agentLinkKey(agent.environmentId, agent.threadId))}
        {@const key = agentWorkspaceKey(agent.environmentId, agent.threadId)}
        <TimelineItemRow
          title={agent.title}
          selected={focusedSurfaceKey === key}
          visible={visibleSurfaceKeys.has(key)}
          otherTasks={tasksForAgent(agent.environmentId, agent.threadId).filter((t) => t.id !== entry.task.id)}
          removeLabel={copyPlain("browser.timeline.unlink_item")}
          onOpen={(e: MouseEvent) => onOpenAgent(agent, e.shiftKey)}
          onSplit={() =>
            onSplitSurface({ kind: "agent", environmentId: agent.environmentId, threadId: agent.threadId })}
          onRemove={() => onUnlinkAgent(agent)}
          onDragStart={(e: DragEvent) => startDrag(e, { kind: "agent", ...agent }, agent.title)}
          onDragEnd={() => drag.clear()}
        >
          {#snippet leading()}<Icon name="bot" class="size-3 shrink-0 text-muted-foreground" />{/snippet}
        </TimelineItemRow>
      {/each}

      {#each entry.task.canvasBoards as board (board.boardId)}
        {@const key = canvasWorkspaceKey(board.boardId)}
        <TimelineItemRow
          title={board.title}
          selected={focusedSurfaceKey === key}
          visible={visibleSurfaceKeys.has(key)}
          otherTasks={tasksForCanvas(board.boardId).filter((t) => t.id !== entry.task.id)}
          removeLabel={copyPlain("browser.timeline.unlink_item")}
          onOpen={(e: MouseEvent) => onOpenCanvas(board, e.shiftKey)}
          onSplit={() => onSplitSurface({ kind: "canvas", boardId: board.boardId })}
          onRemove={() => onUnlinkCanvas(board)}
          onDragStart={(e: DragEvent) => startDrag(e, { kind: "canvas", ...board }, board.title)}
          onDragEnd={() => drag.clear()}
        >
          {#snippet leading()}<Icon name="pen" class="size-3 shrink-0 text-muted-foreground" />{/snippet}
        </TimelineItemRow>
      {/each}

      {#each liveTabs as tab (tab.uid)}
        {@const owners = tasksForTab(tab.uid)}
        {@const shared = owners.length > 1}
        {@const key = tabWorkspaceKey(tab.uid)}
        <TimelineItemRow
          title={tab.title || tab.url}
          selected={focusedSurfaceKey === key}
          visible={visibleSurfaceKeys.has(key)}
          otherTasks={owners.filter((t) => t.id !== entry.task.id)}
          removeLabel={copyPlain(shared ? "browser.timeline.unlink_tab" : "browser.sidebar.close_tab")}
          onOpen={(e: MouseEvent) => onSelectTab(tab, e.shiftKey)}
          onSplit={() => onSplitSurface({ kind: "browser", tabUid: tab.uid })}
          onRemove={() => onRemoveTabFromTask(tab, shared)}
          onDragStart={(e: DragEvent) => startDrag(e, { kind: "browser", tabUid: tab.uid }, tab.title || tab.url)}
          onDragEnd={() => drag.clear()}
        >
          {#snippet leading()}
            {#if tab.loading}
              <Icon
                name="loader"
                class="size-3 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none"
              />
            {:else if tab.favicon}
              <img src={tab.favicon} alt="" draggable={false} class="size-3 shrink-0 rounded-xs object-contain" />
            {:else}
              <Icon name="globe" class="size-3 shrink-0 text-muted-foreground" />
            {/if}
          {/snippet}
          {#snippet extraAction()}
            <Button
              variant="ghost"
              size="icon-xs"
              tabindex={-1}
              aria-label={copyPlain("browser.timeline.assign_tasks")}
              class="opacity-0 transition-opacity group-hover/row:opacity-100"
              onclick={(e: MouseEvent) => {
                e.stopPropagation();
                onAssignTab(tab);
              }}
            >
              <Icon name="tag" class="size-2.5" />
            </Button>
          {/snippet}
        </TimelineItemRow>
      {/each}

      {#if entry.task.closedTabs.length > 0}
        <button
          type="button"
          tabindex={-1}
          class="flex h-5 items-center gap-1 px-1 text-2xs text-muted-foreground transition-colors hover:text-foreground"
          onclick={() => (showClosed = !showClosed)}
        >
          <Icon name={showClosed ? "chevron-down" : "chevron-right"} class="size-2.5" />
          <span class="tabular-nums">
            <Copy id="browser.timeline.closed_count" params={{ count: entry.task.closedTabs.length }} />
          </span>
        </button>
        {#if showClosed}
          {#each entry.task.closedTabs as snap (snap.url)}
            <div
              class="group/row flex h-6 items-center gap-1 rounded-control px-1 text-xs text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
            >
              <button
                type="button"
                tabindex={-1}
                class="flex min-w-0 flex-1 items-center gap-1.5 text-left outline-none"
                onclick={() => onReopenSnapshot(snap)}
              >
                <Icon name="rotate-ccw" class="size-2.5 shrink-0" />
                <span class="min-w-0 flex-1 truncate">{snap.title}</span>
              </button>
              <Button
                variant="ghost"
                size="icon-xs"
                tabindex={-1}
                aria-label={copyPlain("browser.timeline.dismiss_closed")}
                class="opacity-0 transition-opacity group-hover/row:opacity-100"
                onclick={(e: MouseEvent) => {
                  e.stopPropagation();
                  onDismissSnapshot(snap.url);
                }}
              >
                <Icon name="x" class="size-2.5" />
              </Button>
            </div>
          {/each}
        {/if}
      {/if}

      {#if itemCount === 0 && entry.task.closedTabs.length === 0}
        <p class="px-1 py-0.5 text-2xs text-muted-foreground">
          <Copy id="browser.timeline.empty_task" />
        </p>
      {/if}

      <div class="mt-0.5 flex items-center gap-1 pt-0.5">
        <Button
          variant="ghost"
          size="sm"
          tabindex={-1}
          class="h-5 px-1.5 text-2xs text-muted-foreground"
          onclick={onNewTabInTask}
        >
          <Icon name="plus" class="size-2.5" />
          <span><Copy id="browser.timeline.add_tab" /></span>
        </Button>
        <Button
          variant="ghost"
          size="sm"
          tabindex={-1}
          class="h-5 px-1.5 text-2xs text-muted-foreground"
          onclick={() => onOpenLinkPicker("outliner")}
        >
          <Icon name="link" class="size-2.5" />
          <span><Copy id="browser.timeline.link_items" /></span>
        </Button>
        {#if entry.active}
          <Button
            variant="ghost"
            size="sm"
            tabindex={-1}
            class="ml-auto h-5 px-1.5 text-2xs text-muted-foreground"
            onclick={onPauseTask}
          >
            <Icon name="pause" class="size-2.5" />
            <span><Copy id="browser.timeline.pause_task" /></span>
          </Button>
        {:else}
          <Button
            variant="ghost"
            size="sm"
            tabindex={-1}
            class="ml-auto h-5 px-1.5 text-2xs text-muted-foreground"
            onclick={onResumeTask}
          >
            <Icon name="play" class="size-2.5" />
            <span><Copy id="browser.timeline.resume_task" /></span>
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            tabindex={-1}
            aria-label={copyPlain("browser.timeline.delete_task")}
            class="text-muted-foreground hover:text-destructive"
            onclick={onDeleteTask}
          >
            <Icon name="trash" class="size-2.5" />
          </Button>
        {/if}
      </div>
    </div>
  {/if}
</div>
