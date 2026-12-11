<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Button, Icon, Tooltip, cn } from "@context/ui";
  import type { BrowserTabSummary } from "$shared/browser-ipc";
  import { copyPlain } from "../copy";
  import type { TaskDragController } from "./drag.svelte";
  import { formatDuration } from "./model";
  import { buildTaskSidebarEntries, type TaskSidebarItem } from "./task-items";
  import TimelineClosedTabs from "./TimelineClosedTabs.svelte";
  import TimelineItemRow from "./TimelineItemRow.svelte";
  import {
    taskDotClass,
    taskMutedDotClass,
    type MoveSurfaceRequest,
    type PaneSurface,
    type ReorderTaskItemRequest,
    type TaskAgentLink,
    type TaskCanvasLink,
    type TaskCardEntry,
    type TaskLinkRef,
    type TaskOutlinerLink,
    type TaskTabSnapshot,
    type TaskTerminalLink,
    type TimelineTask,
  } from "./types";

  const {
    entry,
    expanded,
    liveTabsByUid,
    liveTitlesByKey,
    focusedSurfaceKey,
    visibleSurfaceKeys,
    tasksForTab,
    tasksForOutliner,
    tasksForAgent,
    tasksForCanvas,
    tasksForTerminal,
    onToggleExpand,
    onActivateTask,
    onPauseTask,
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
    onOpenTerminal,
    onUnlinkTerminal,
    onSplitSurface,
    onUnsplitGroup,
    onReorderItem,
    onOpenLinkPicker,
    onNewTabInTask,
    drag,
    onMoveSurface,
  }: {
    entry: TaskCardEntry;
    expanded: boolean;
    liveTabsByUid: ReadonlyMap<string, BrowserTabSummary>;
    liveTitlesByKey: ReadonlyMap<string, string>;
    focusedSurfaceKey: string | null;
    visibleSurfaceKeys: ReadonlySet<string>;
    tasksForTab: (uid: string) => readonly TimelineTask[];
    tasksForOutliner: (threadId: string) => readonly TimelineTask[];
    tasksForAgent: (envId: string, threadId: string) => readonly TimelineTask[];
    tasksForCanvas: (boardId: string) => readonly TimelineTask[];
    tasksForTerminal: (envId: string, threadId: string, terminalId: string) => readonly TimelineTask[];
    onToggleExpand: () => void;
    onActivateTask: () => void;
    onPauseTask: () => void;
    onDeleteTask: () => void;
    onSelectTab: (tab: BrowserTabSummary, split: boolean) => void;
    onRemoveTabFromTask: (tab: BrowserTabSummary, shared: boolean) => void;
    onAssignTab: (tab: BrowserTabSummary) => void;
    onReopenSnapshot: (snap: TaskTabSnapshot, split: boolean) => void;
    onDismissSnapshot: (url: string) => void;
    onOpenOutliner: (link: TaskOutlinerLink, split: boolean) => void;
    onUnlinkOutliner: (link: TaskOutlinerLink) => void;
    onOpenAgent: (link: TaskAgentLink, split: boolean) => void;
    onUnlinkAgent: (link: TaskAgentLink) => void;
    onOpenCanvas: (link: TaskCanvasLink, split: boolean) => void;
    onUnlinkCanvas: (link: TaskCanvasLink) => void;
    onOpenTerminal: (link: TaskTerminalLink, split: boolean) => void;
    onUnlinkTerminal: (link: TaskTerminalLink) => void;
    onSplitSurface: (surface: PaneSurface) => void;
    onUnsplitGroup: (memberKey: string) => void;
    onReorderItem: (req: ReorderTaskItemRequest) => void;
    onOpenLinkPicker: (kind: "tabs" | "outliner" | "agents" | "canvas" | "terminals") => void;
    onNewTabInTask: () => void;
    drag: TaskDragController;
    onMoveSurface: (req: MoveSurfaceRequest) => void;
  } = $props();

  const dropOver = $derived(drag.isOver(entry.task.id));
  const sidebarEntries = $derived(buildTaskSidebarEntries(entry.task, liveTabsByUid, liveTitlesByKey));
  const liveTabCount = $derived(entry.task.tabUids.filter((uid) => liveTabsByUid.has(uid)).length);
  const terminalCount = $derived((entry.task.terminals ?? []).length);
  const itemCount = $derived(
    liveTabCount +
      entry.task.outlinerThreads.length +
      entry.task.agentThreads.length +
      entry.task.canvasBoards.length +
      terminalCount,
  );
  const hasItems = $derived(itemCount > 0 || entry.task.closedTabs.length > 0);
  const hasFocusedChild = $derived(
    focusedSurfaceKey !== null &&
      sidebarEntries.some((itemEntry) =>
        itemEntry.kind === "single"
          ? itemEntry.item.key === focusedSurfaceKey
          : itemEntry.items.some((m) => m.key === focusedSurfaceKey),
      ),
  );
  const dotTone = $derived(
    entry.active
      ? cn(
          "size-[7px] surface-ceramic-swatch",
          taskDotClass(entry.task.color),
          !expanded && hasItems && "ring-[3px] ring-foreground/15",
        )
      : cn(
          "size-[5px]",
          taskMutedDotClass(entry.task.color),
          !expanded && hasItems && "ring-[3px] ring-muted-foreground/25",
        ),
  );

  function beginDrag(event: PointerEvent, surfaceKey: string, item: TaskLinkRef, label: string): void {
    drag.begin(
      event,
      { key: `${entry.task.id}:${surfaceKey}`, surfaceKey, item, fromTaskId: entry.task.id, label },
      { onMove: onMoveSurface, onReorder: onReorderItem },
    );
  }

  function isRowDragging(surfaceKey: string): boolean {
    return drag.dragging && drag.active?.key === `${entry.task.id}:${surfaceKey}`;
  }
</script>

{#snippet renderSidebarItem(item: TaskSidebarItem, groupKey: string | null, dropLine: "before" | "after" | null)}
  {@const indent = groupKey === null}
  {#if item.kind === "outliner"}
    <TimelineItemRow
      title={item.link.title}
      {indent}
      selected={focusedSurfaceKey === item.key}
      visible={visibleSurfaceKeys.has(item.key)}
      dragging={isRowDragging(item.key)}
      {dropLine}
      otherTasks={tasksForOutliner(item.link.threadId).filter((t) => t.id !== entry.task.id)}
      removeLabel={copyPlain("browser.timeline.unlink_item")}
      onOpen={(e: MouseEvent) => onOpenOutliner(item.link, e.shiftKey)}
      onSplit={() => onSplitSurface({ kind: "outliner", threadId: item.link.threadId })}
      onUnsplit={groupKey ? () => onUnsplitGroup(groupKey) : undefined}
      onRemove={() => onUnlinkOutliner(item.link)}
      onPointerDown={(e: PointerEvent) => beginDrag(e, item.key, { kind: "outliner", ...item.link }, item.link.title)}
    >
      {#snippet leading()}<Icon name="list-tree" class="size-3 shrink-0 text-muted-foreground" />{/snippet}
    </TimelineItemRow>
  {:else if item.kind === "agent"}
    <TimelineItemRow
      title={item.link.title}
      {indent}
      selected={focusedSurfaceKey === item.key}
      visible={visibleSurfaceKeys.has(item.key)}
      dragging={isRowDragging(item.key)}
      {dropLine}
      otherTasks={tasksForAgent(item.link.environmentId, item.link.threadId).filter((t) => t.id !== entry.task.id)}
      removeLabel={copyPlain("browser.timeline.unlink_item")}
      onOpen={(e: MouseEvent) => onOpenAgent(item.link, e.shiftKey)}
      onSplit={() =>
        onSplitSurface({ kind: "agent", environmentId: item.link.environmentId, threadId: item.link.threadId })}
      onUnsplit={groupKey ? () => onUnsplitGroup(groupKey) : undefined}
      onRemove={() => onUnlinkAgent(item.link)}
      onPointerDown={(e: PointerEvent) => beginDrag(e, item.key, { kind: "agent", ...item.link }, item.link.title)}
    >
      {#snippet leading()}<Icon name="bot" class="size-3 shrink-0 text-muted-foreground" />{/snippet}
    </TimelineItemRow>
  {:else if item.kind === "canvas"}
    <TimelineItemRow
      title={item.link.title}
      {indent}
      selected={focusedSurfaceKey === item.key}
      visible={visibleSurfaceKeys.has(item.key)}
      dragging={isRowDragging(item.key)}
      {dropLine}
      otherTasks={tasksForCanvas(item.link.boardId).filter((t) => t.id !== entry.task.id)}
      removeLabel={copyPlain("browser.timeline.unlink_item")}
      onOpen={(e: MouseEvent) => onOpenCanvas(item.link, e.shiftKey)}
      onSplit={() => onSplitSurface({ kind: "canvas", boardId: item.link.boardId })}
      onUnsplit={groupKey ? () => onUnsplitGroup(groupKey) : undefined}
      onRemove={() => onUnlinkCanvas(item.link)}
      onPointerDown={(e: PointerEvent) => beginDrag(e, item.key, { kind: "canvas", ...item.link }, item.link.title)}
    >
      {#snippet leading()}<Icon name="pen" class="size-3 shrink-0 text-muted-foreground" />{/snippet}
    </TimelineItemRow>
  {:else if item.kind === "terminal"}
    <TimelineItemRow
      title={item.link.title}
      selected={focusedSurfaceKey === item.key}
      visible={visibleSurfaceKeys.has(item.key)}
      dragging={isRowDragging(item.key)}
      {dropLine}
      otherTasks={tasksForTerminal(item.link.environmentId, item.link.threadId, item.link.terminalId).filter(
        (t) => t.id !== entry.task.id,
      )}
      removeLabel={copyPlain("browser.timeline.unlink_item")}
      onOpen={(e: MouseEvent) => onOpenTerminal(item.link, e.shiftKey)}
      onSplit={() =>
        onSplitSurface({
          kind: "terminal",
          environmentId: item.link.environmentId,
          threadId: item.link.threadId,
          terminalId: item.link.terminalId,
          ...(item.link.cwd ? { cwd: item.link.cwd } : {}),
        })}
      onUnsplit={groupKey ? () => onUnsplitGroup(groupKey) : undefined}
      onRemove={() => onUnlinkTerminal(item.link)}
      onPointerDown={(e: PointerEvent) => beginDrag(e, item.key, { kind: "terminal", ...item.link }, item.link.title)}
    >
      {#snippet leading()}<Icon name="terminal" class="size-3 shrink-0 text-muted-foreground" />{/snippet}
    </TimelineItemRow>
  {:else}
    {@const tab = item.tab}
    {@const owners = tasksForTab(tab.uid)}
    {@const shared = owners.length > 1}
    <TimelineItemRow
      title={tab.title || tab.url}
      {indent}
      selected={focusedSurfaceKey === item.key}
      visible={visibleSurfaceKeys.has(item.key)}
      dragging={isRowDragging(item.key)}
      {dropLine}
      otherTasks={owners.filter((t) => t.id !== entry.task.id)}
      removeLabel={copyPlain(shared ? "browser.timeline.unlink_tab" : "browser.sidebar.close_tab")}
      onOpen={(e: MouseEvent) => onSelectTab(tab, e.shiftKey)}
      onSplit={() => onSplitSurface({ kind: "browser", tabUid: tab.uid })}
      onUnsplit={groupKey ? () => onUnsplitGroup(groupKey) : undefined}
      onRemove={() => onRemoveTabFromTask(tab, shared)}
      onPointerDown={(e: PointerEvent) =>
        beginDrag(e, item.key, { kind: "browser", tabUid: tab.uid }, tab.title || tab.url)}
    >
      {#snippet leading()}
        {#if tab.loading}
          <Icon name="loader" class="size-3 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" />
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
          class="size-4 text-muted-foreground hover:text-foreground"
          onclick={(e: MouseEvent) => {
            e.stopPropagation();
            onAssignTab(tab);
          }}
        >
          <Icon name="tag" class="size-2.5" />
        </Button>
      {/snippet}
    </TimelineItemRow>
  {/if}
{/snippet}

<div
  role="region"
  aria-label={entry.task.name}
  class={cn("flex flex-col transition-colors", dropOver && "rounded-control bg-sidebar-accent/60 ring-2 ring-ring/40")}
  data-timeline-task={entry.task.id}
  data-drop-workspace={entry.task.id}
  data-drop-label={entry.task.name}
>
  <div
    class={cn(
      "group flex items-center gap-1 rounded-control px-1.5 py-0.5 leading-4 transition-colors",
      entry.active && (!expanded || !hasFocusedChild) && "surface-row-selected",
    )}
  >
    <button
      type="button"
      tabindex={-1}
      class="flex min-w-0 flex-1 items-center gap-1 text-left outline-none"
      onclick={onActivateTask}
    >
      <span class="flex w-3 shrink-0 items-center justify-center">
        <span class={cn("block shrink-0 rounded-full", dotTone)}></span>
      </span>
      <span
        class={cn(
          "min-w-0 flex-1 truncate text-xs",
          entry.active ? "font-medium text-foreground" : "text-sidebar-foreground hover:text-foreground",
        )}
      >
        {entry.task.name}
      </span>
      {#if !expanded && itemCount > 0}
        <span class="shrink-0 text-3xs font-normal text-muted-foreground/70 tabular-nums">{itemCount}</span>
      {/if}
    </button>

    <div class="hidden shrink-0 items-center group-hover:flex">
      <Tooltip label={copyPlain("browser.timeline.add_tab")} side="top">
        <Button
          variant="ghost"
          size="icon-xs"
          tabindex={-1}
          aria-label={copyPlain("browser.timeline.add_tab")}
          class="size-4 text-muted-foreground hover:text-foreground"
          onclick={(e: MouseEvent) => {
            e.stopPropagation();
            onNewTabInTask();
          }}
        >
          <Icon name="plus" class="size-2.5" />
        </Button>
      </Tooltip>
      <Tooltip label={copyPlain("browser.timeline.link_items")} side="top">
        <Button
          variant="ghost"
          size="icon-xs"
          tabindex={-1}
          aria-label={copyPlain("browser.timeline.link_items")}
          class="size-4 text-muted-foreground hover:text-foreground"
          onclick={(e: MouseEvent) => {
            e.stopPropagation();
            onOpenLinkPicker("outliner");
          }}
        >
          <Icon name="link" class="size-2.5" />
        </Button>
      </Tooltip>
      {#if entry.active}
        <Tooltip label={copyPlain("browser.timeline.pause_task")} side="top">
          <Button
            variant="ghost"
            size="icon-xs"
            tabindex={-1}
            aria-label={copyPlain("browser.timeline.pause_task")}
            class="size-4 text-muted-foreground hover:text-foreground"
            onclick={(e: MouseEvent) => {
              e.stopPropagation();
              onPauseTask();
            }}
          >
            <Icon name="pause" class="size-2.5" />
          </Button>
        </Tooltip>
      {:else}
        <Tooltip label={copyPlain("browser.timeline.delete_task")} side="top">
          <Button
            variant="ghost"
            size="icon-xs"
            tabindex={-1}
            aria-label={copyPlain("browser.timeline.delete_task")}
            class="size-4 text-muted-foreground hover:text-destructive"
            onclick={(e: MouseEvent) => {
              e.stopPropagation();
              onDeleteTask();
            }}
          >
            <Icon name="trash" class="size-2.5" />
          </Button>
        </Tooltip>
      {/if}
      <Button
        variant="ghost"
        size="icon-xs"
        tabindex={-1}
        aria-label={copyPlain(expanded ? "browser.timeline.collapse" : "browser.timeline.expand")}
        class="size-4 text-muted-foreground hover:text-foreground"
        onclick={(e: MouseEvent) => {
          e.stopPropagation();
          onToggleExpand();
        }}
      >
        <Icon name={expanded ? "chevron-down" : "chevron-right"} class="size-2.5" />
      </Button>
    </div>

    {#if entry.active}
      <span class="shrink-0 text-3xs text-muted-foreground/70 tabular-nums group-hover:hidden">
        <Copy id="browser.timeline.now_badge" />
      </span>
    {:else if entry.durationMs > 0}
      <span class="shrink-0 text-3xs text-muted-foreground/70 tabular-nums group-hover:hidden">
        {formatDuration(entry.durationMs)}
      </span>
    {/if}
  </div>

  {#if expanded && (hasItems || entry.active)}
    <div class="relative flex flex-col">
      <span
        aria-hidden="true"
        class="surface-indent-rail pointer-events-none absolute top-0.5 bottom-0.5 z-10 w-px"
        style:left="11.5px"
      ></span>
      {#each sidebarEntries as itemEntry (itemEntry.kind === "single" ? itemEntry.item.key : `split:${itemEntry.groupKey}`)}
        {#if itemEntry.kind === "single"}
          <div data-reorder-task={entry.task.id} data-reorder-key={itemEntry.item.key}>
            {@render renderSidebarItem(itemEntry.item, null, drag.reorderLineFor(entry.task.id, itemEntry.item.key))}
          </div>
        {:else}
          {@const groupVisible = itemEntry.items.some((m) => visibleSurfaceKeys.has(m.key))}
          {@const groupDropLine = drag.reorderLineFor(entry.task.id, itemEntry.groupKey)}
          <div
            data-reorder-task={entry.task.id}
            data-reorder-key={itemEntry.groupKey}
            data-split-group={itemEntry.groupKey}
            class={cn(
              "relative my-0.5 ml-4 flex flex-col rounded-control border p-px transition-colors",
              groupVisible
                ? "surface-row-selected-muted border-ring/45"
                : "border-sidebar-border/70 hover:border-border",
            )}
          >
            {#if groupDropLine === "before"}
              <span class="pointer-events-none absolute inset-x-1 -top-0.5 h-0.5 rounded-full bg-ring"></span>
            {:else if groupDropLine === "after"}
              <span class="pointer-events-none absolute inset-x-1 -bottom-0.5 h-0.5 rounded-full bg-ring"></span>
            {/if}
            {#each itemEntry.items as member, idx (member.key)}
              {#if idx > 0}
                <div class="mx-1.5 border-t border-sidebar-border/50"></div>
              {/if}
              {@render renderSidebarItem(member, itemEntry.groupKey, null)}
            {/each}
          </div>
        {/if}
      {/each}

      <TimelineClosedTabs closedTabs={entry.task.closedTabs} {onReopenSnapshot} {onDismissSnapshot} />

      {#if entry.active && itemCount === 0 && entry.task.closedTabs.length === 0}
        <p class="px-1.5 py-0.5 text-2xs leading-4 text-muted-foreground">
          <span class="block pl-4"><Copy id="browser.timeline.empty_task" /></span>
        </p>
      {/if}
    </div>
  {/if}
</div>
