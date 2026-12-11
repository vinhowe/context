<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Button, Icon, Tooltip, cn } from "@context/ui";
  import type { BrowserTabSummary } from "$shared/browser-ipc";
  import GutterMark from "../GutterMark.svelte";
  import GutterRow from "../GutterRow.svelte";
  import { copyPlain } from "../copy";
  import type { TaskDragController } from "./drag.svelte";
  import { formatDuration } from "./model";
  import { itemRowId, splitRowId, taskRowId } from "./sidebar-tree";
  import { buildTaskSidebarEntries, listTaskClosedItems, type TaskSidebarItem } from "./task-items";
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
    type TaskClosedItem,
    type TaskLinkRef,
    type TaskOutlinerLink,
    type TimelineTask,
  } from "./types";

  const {
    entry,
    expanded,
    collapsedSplits,
    closedExpanded,
    cursorRowId = null,
    sidebarFocused = false,
    renamingRowId = null,
    renameDraft = "",
    onRenameDraftChange,
    onCommitRename,
    onCancelRename,
    liveTabsByUid,
    liveTitlesByKey,
    focusedSurfaceKey,
    visibleSurfaceKeys,
    tasksForTab,
    tasksForOutliner,
    tasksForAgent,
    tasksForCanvas,
    onToggleExpand,
    onToggleSplitExpand,
    onToggleClosedExpand,
    onActivateTask,
    onPauseTask,
    onDeleteTask,
    onFocusSplitGroup,
    onSelectTab,
    onRemoveTabFromTask,
    onAssignTab,
    onRestoreClosedItem,
    onDismissClosedItem,
    onOpenOutliner,
    onUnlinkOutliner,
    onOpenAgent,
    onUnlinkAgent,
    onOpenCanvas,
    onUnlinkCanvas,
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
    collapsedSplits: ReadonlySet<string>;
    closedExpanded: boolean;
    cursorRowId?: string | null;
    sidebarFocused?: boolean;
    renamingRowId?: string | null;
    renameDraft?: string;
    onRenameDraftChange?: (value: string) => void;
    onCommitRename?: () => void;
    onCancelRename?: () => void;
    liveTabsByUid: ReadonlyMap<string, BrowserTabSummary>;
    liveTitlesByKey: ReadonlyMap<string, string>;
    focusedSurfaceKey: string | null;
    visibleSurfaceKeys: ReadonlySet<string>;
    tasksForTab: (uid: string) => readonly TimelineTask[];
    tasksForOutliner: (threadId: string) => readonly TimelineTask[];
    tasksForAgent: (envId: string, threadId: string) => readonly TimelineTask[];
    tasksForCanvas: (boardId: string) => readonly TimelineTask[];
    onToggleExpand: () => void;
    onToggleSplitExpand: (splitId: string) => void;
    onToggleClosedExpand: () => void;
    onActivateTask: () => void;
    onPauseTask: () => void;
    onDeleteTask: () => void;
    onFocusSplitGroup: (groupKey: string) => void;
    onSelectTab: (tab: BrowserTabSummary, split: boolean) => void;
    onRemoveTabFromTask: (tab: BrowserTabSummary, shared: boolean) => void;
    onAssignTab: (tab: BrowserTabSummary) => void;
    onRestoreClosedItem: (item: TaskClosedItem, split: boolean) => void;
    onDismissClosedItem: (item: TaskClosedItem) => void;
    onOpenOutliner: (link: TaskOutlinerLink, split: boolean) => void;
    onUnlinkOutliner: (link: TaskOutlinerLink) => void;
    onOpenAgent: (link: TaskAgentLink, split: boolean) => void;
    onUnlinkAgent: (link: TaskAgentLink) => void;
    onOpenCanvas: (link: TaskCanvasLink, split: boolean) => void;
    onUnlinkCanvas: (link: TaskCanvasLink) => void;
    onSplitSurface: (surface: PaneSurface) => void;
    onUnsplitGroup: (memberKey: string) => void;
    onReorderItem: (req: ReorderTaskItemRequest) => void;
    onOpenLinkPicker: (kind: "tabs" | "outliner" | "agents" | "canvas") => void;
    onNewTabInTask: () => void;
    drag: TaskDragController;
    onMoveSurface: (req: MoveSurfaceRequest) => void;
  } = $props();

  const dropOver = $derived(drag.isOver(entry.task.id));
  const sidebarEntries = $derived(buildTaskSidebarEntries(entry.task, liveTabsByUid, liveTitlesByKey));
  const closedItems = $derived(listTaskClosedItems(entry.task));
  const liveTabCount = $derived(entry.task.tabUids.filter((uid) => liveTabsByUid.has(uid)).length);
  const itemCount = $derived(
    liveTabCount + entry.task.outlinerThreads.length + entry.task.agentThreads.length + entry.task.canvasBoards.length,
  );
  const hasItems = $derived(itemCount > 0 || closedItems.length > 0);
  const hasFocusedChild = $derived(
    focusedSurfaceKey !== null &&
      sidebarEntries.some((itemEntry) =>
        itemEntry.kind === "single"
          ? itemEntry.item.key === focusedSurfaceKey
          : itemEntry.items.some((m) => m.key === focusedSurfaceKey),
      ),
  );
  const tRowId = $derived(taskRowId(entry.task.id));
  const taskRowSelected = $derived(
    sidebarFocused ? cursorRowId === tRowId : entry.active && (!expanded || !hasFocusedChild),
  );
  const taskRowMuted = $derived(
    sidebarFocused && cursorRowId !== tRowId && entry.active && (!expanded || !hasFocusedChild),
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

  function autofocusInput(node: HTMLInputElement): void {
    node.focus();
    node.select();
  }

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

  function itemSelection(surfaceKey: string): { selected: boolean; mutedSelected: boolean } {
    const rId = itemRowId(entry.task.id, surfaceKey);
    const isStageFocused = entry.active && focusedSurfaceKey === surfaceKey;
    const isStageVisible = entry.active && visibleSurfaceKeys.has(surfaceKey);
    if (sidebarFocused) {
      return {
        selected: cursorRowId === rId,
        mutedSelected: cursorRowId !== rId && (isStageFocused || isStageVisible),
      };
    }
    return {
      selected: isStageFocused,
      mutedSelected: !isStageFocused && isStageVisible,
    };
  }
</script>

{#snippet renderSidebarItem(
  item: TaskSidebarItem,
  depth: 1 | 2,
  groupKey: string | null,
  dropLine: "before" | "after" | null,
)}
  {@const rId = itemRowId(entry.task.id, item.key)}
  {@const sel = itemSelection(item.key)}
  {#if item.kind === "outliner"}
    <TimelineItemRow
      rowId={rId}
      {depth}
      title={item.link.title}
      selected={sel.selected}
      mutedSelected={sel.mutedSelected}
      visible={entry.active && visibleSurfaceKeys.has(item.key)}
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
      rowId={rId}
      {depth}
      title={item.link.title}
      selected={sel.selected}
      mutedSelected={sel.mutedSelected}
      visible={entry.active && visibleSurfaceKeys.has(item.key)}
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
      rowId={rId}
      {depth}
      title={item.link.title}
      selected={sel.selected}
      mutedSelected={sel.mutedSelected}
      visible={entry.active && visibleSurfaceKeys.has(item.key)}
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
  {:else}
    {@const tab = item.tab}
    {@const owners = tasksForTab(tab.uid)}
    {@const shared = owners.length > 1}
    <TimelineItemRow
      rowId={rId}
      {depth}
      title={tab.title || tab.url}
      selected={sel.selected}
      mutedSelected={sel.mutedSelected}
      visible={entry.active && visibleSurfaceKeys.has(item.key)}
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
    data-sidebar-row={tRowId}
    class={cn(
      "group relative flex items-baseline gap-1.5 rounded-control px-1.5 py-0.5 transition-colors",
      taskRowSelected ? "surface-row-selected" : taskRowMuted ? "surface-row-selected-muted" : "",
    )}
  >
    <GutterRow depth={0} selected={taskRowSelected || taskRowMuted}>
      {#snippet mark()}
        <GutterMark font="font-sans">
          <span class={cn("block shrink-0 rounded-full", dotTone)}></span>
        </GutterMark>
      {/snippet}
      {#if renamingRowId === tRowId}
        <input
          type="text"
          value={renameDraft}
          use:autofocusInput
          aria-label={entry.task.name}
          class="w-full rounded-xs bg-background px-1 font-sans font-medium tracking-tight text-foreground outline-none ring-1 ring-ring"
          oninput={(e) => onRenameDraftChange?.(e.currentTarget.value)}
          onkeydown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") {
              e.preventDefault();
              onCommitRename?.();
            } else if (e.key === "Escape") {
              e.preventDefault();
              onCancelRename?.();
            }
          }}
          onblur={() => onCommitRename?.()}
        />
      {:else}
        <button
          type="button"
          tabindex={-1}
          class="flex w-full min-w-0 items-baseline gap-1.5 text-left outline-none"
          onclick={onActivateTask}
        >
          <span
            class={cn(
              "min-w-0 truncate font-sans tracking-tight",
              entry.active ? "font-medium text-foreground" : "text-sidebar-foreground hover:text-foreground",
            )}
          >
            {entry.task.name}
          </span>
          {#if !expanded && itemCount > 0}
            <span class="shrink-0 font-sans text-3xs font-normal text-muted-foreground/70 tabular-nums">
              {itemCount}
            </span>
          {/if}
        </button>
      {/if}
    </GutterRow>

    <div class="hidden shrink-0 items-center self-center group-hover:flex">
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
      <span class="shrink-0 self-center font-sans text-3xs text-muted-foreground/70 tabular-nums group-hover:hidden">
        <Copy id="browser.timeline.now_badge" />
      </span>
    {:else if entry.durationMs > 0}
      <span class="shrink-0 self-center font-sans text-3xs text-muted-foreground/70 tabular-nums group-hover:hidden">
        {formatDuration(entry.durationMs)}
      </span>
    {/if}
  </div>

  {#if expanded && (hasItems || entry.active)}
    {#each sidebarEntries as itemEntry (itemEntry.kind === "single" ? itemEntry.item.key : `split:${itemEntry.groupKey}`)}
      {#if itemEntry.kind === "single"}
        <div data-reorder-task={entry.task.id} data-reorder-key={itemEntry.item.key}>
          {@render renderSidebarItem(itemEntry.item, 1, null, drag.reorderLineFor(entry.task.id, itemEntry.item.key))}
        </div>
      {:else}
        {@const sId = splitRowId(entry.task.id, itemEntry.groupKey)}
        {@const splitExpanded = !collapsedSplits.has(sId)}
        {@const groupVisible = entry.active && itemEntry.items.some((m) => visibleSurfaceKeys.has(m.key))}
        {@const groupDropLine = drag.reorderLineFor(entry.task.id, itemEntry.groupKey)}
        {@const splitSelected = sidebarFocused && cursorRowId === sId}
        {@const splitMuted = !splitSelected && groupVisible && !splitExpanded}
        <div
          data-reorder-task={entry.task.id}
          data-reorder-key={itemEntry.groupKey}
          data-split-group={itemEntry.groupKey}
          data-sidebar-row={sId}
          class={cn(
            "group/split relative flex items-baseline gap-1.5 rounded-control px-1.5 py-0.5 transition-colors select-none",
            splitSelected
              ? "surface-row-selected font-medium text-foreground"
              : splitMuted
                ? "surface-row-selected-muted text-foreground"
                : groupVisible
                  ? "text-foreground"
                  : "text-muted-foreground hover:text-foreground",
          )}
        >
          {#if groupDropLine === "before"}
            <span class="pointer-events-none absolute inset-x-1 top-0 h-0.5 rounded-full bg-ring"></span>
          {:else if groupDropLine === "after"}
            <span class="pointer-events-none absolute inset-x-1 bottom-0 h-0.5 rounded-full bg-ring"></span>
          {/if}
          <GutterRow depth={1} selected={splitSelected || splitMuted}>
            {#snippet mark()}
              <GutterMark font="font-sans">
                <Icon
                  name="distribute-h"
                  class={cn("size-3 shrink-0", groupVisible ? "text-foreground" : "text-muted-foreground")}
                />
              </GutterMark>
            {/snippet}
            {#if renamingRowId === sId}
              <input
                type="text"
                value={renameDraft}
                use:autofocusInput
                aria-label={copyPlain("browser.timeline.split_view")}
                class="w-full rounded-xs bg-background px-1 font-sans tracking-tight text-foreground outline-none ring-1 ring-ring"
                oninput={(e) => onRenameDraftChange?.(e.currentTarget.value)}
                onkeydown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter") {
                    e.preventDefault();
                    onCommitRename?.();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    onCancelRename?.();
                  }
                }}
                onblur={() => onCommitRename?.()}
              />
            {:else}
              <button
                type="button"
                tabindex={-1}
                class="flex w-full min-w-0 items-baseline gap-1.5 text-left outline-none"
                onclick={() => onFocusSplitGroup(itemEntry.groupKey)}
              >
                <span class="min-w-0 truncate font-sans tracking-tight">
                  {#if itemEntry.label}{itemEntry.label}{:else}<Copy id="browser.timeline.split_view" />{/if}
                </span>
                {#if !splitExpanded}
                  <span class="shrink-0 font-sans text-3xs font-normal text-muted-foreground/70 tabular-nums">
                    {itemEntry.items.length}
                  </span>
                {/if}
              </button>
            {/if}
          </GutterRow>
          <span data-row-action class="hidden shrink-0 items-center self-center group-hover/split:flex">
            <Tooltip label={copyPlain("browser.multiplex.separate_split")} side="top">
              <Button
                variant="ghost"
                size="icon-xs"
                tabindex={-1}
                aria-label={copyPlain("browser.multiplex.separate_split")}
                class="size-4 text-muted-foreground hover:text-foreground"
                onclick={(e: MouseEvent) => {
                  e.stopPropagation();
                  onUnsplitGroup(itemEntry.groupKey);
                }}
              >
                <Icon name="ungroup" class="size-2.5" />
              </Button>
            </Tooltip>
            <Button
              variant="ghost"
              size="icon-xs"
              tabindex={-1}
              aria-label={copyPlain(splitExpanded ? "browser.timeline.collapse" : "browser.timeline.expand")}
              class="size-4 text-muted-foreground hover:text-foreground"
              onclick={(e: MouseEvent) => {
                e.stopPropagation();
                onToggleSplitExpand(sId);
              }}
            >
              <Icon name={splitExpanded ? "chevron-down" : "chevron-right"} class="size-2.5" />
            </Button>
          </span>
        </div>
        {#if splitExpanded}
          {#each itemEntry.items as member (member.key)}
            {@render renderSidebarItem(member, 2, itemEntry.groupKey, null)}
          {/each}
        {/if}
      {/if}
    {/each}

    <TimelineClosedTabs
      taskId={entry.task.id}
      {closedItems}
      expanded={closedExpanded}
      {cursorRowId}
      {sidebarFocused}
      onToggle={onToggleClosedExpand}
      onRestoreItem={onRestoreClosedItem}
      onDismissItem={onDismissClosedItem}
    />

    {#if entry.active && itemCount === 0 && closedItems.length === 0}
      <div class="px-1.5 py-0.5 text-muted-foreground">
        <GutterRow depth={1}>
          {#snippet mark()}
            <GutterMark font="font-sans" ariaHidden><span class="size-1"></span></GutterMark>
          {/snippet}
          <span class="font-sans text-2xs"><Copy id="browser.timeline.empty_task" /></span>
        </GutterRow>
      </div>
    {/if}
  {/if}
</div>
