<script lang="ts">
  import { Copy } from "@context/dev-review";
  import {
    AgentStatusDot,
    agentStatusVisual,
    rollupAgentStatuses,
    type AgentStatusRollup,
    type AgentThreadStatus,
    type AgentThreadSummary,
  } from "@context/agents";
  import { Button, Icon, Tooltip, cn } from "@context/ui";
  import type { BrowserTabSummary } from "$shared/browser-ipc";
  import type { VimMode } from "../editor";
  import BrowserTabFavicon from "../browser/BrowserTabFavicon.svelte";
  import GutterMark from "../GutterMark.svelte";
  import GutterRow from "../GutterRow.svelte";
  import InlineVimLine from "../InlineVimLine.svelte";
  import { copyPlain } from "../copy";
  import { rowTint } from "../stance";
  import type { TaskDragController } from "./drag.svelte";
  import { formatDuration } from "./model";
  import { itemRowId, splitRowId, taskRowId } from "./sidebar-tree";
  import { buildTaskSidebarEntries, listTaskClosedItems, type TaskSidebarItem } from "./task-items";
  import RowHoverActions from "./RowHoverActions.svelte";
  import TimelineClosedTabs from "./TimelineClosedTabs.svelte";
  import TimelineItemRow from "./TimelineItemRow.svelte";
  import {
    isTaskPrivate,
    taskDisplayLabel,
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
    type TaskTerminalLink,
    type TimelineTask,
  } from "./types";

  const {
    entry,
    expanded,
    collapsedSplits,
    closedExpanded,
    cursorRowId = null,
    sidebarFocused = false,
    editingRow = null,
    onCommitEdit,
    onCancelEdit,
    onEditMode,
    liveTabsByUid,
    liveTitlesByKey,
    agentByKey,
    focusedSurfaceKey,
    visibleSurfaceKeys,
    tasksForTab,
    tasksForOutliner,
    tasksForAgent,
    tasksForCanvas,
    tasksForTerminal,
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
    collapsedSplits: ReadonlySet<string>;
    closedExpanded: boolean;
    cursorRowId?: string | null;
    sidebarFocused?: boolean;
    editingRow?: { readonly rowId: string; readonly doc: string; readonly insert: "start" | "end" | false } | null;
    onCommitEdit?: (text: string) => void;
    onCancelEdit?: () => void;
    onEditMode?: (mode: VimMode) => void;
    liveTabsByUid: ReadonlyMap<string, BrowserTabSummary>;
    liveTitlesByKey: ReadonlyMap<string, string>;
    agentByKey: ReadonlyMap<string, AgentThreadSummary>;
    focusedSurfaceKey: string | null;
    visibleSurfaceKeys: ReadonlySet<string>;
    tasksForTab: (uid: string) => readonly TimelineTask[];
    tasksForOutliner: (threadId: string) => readonly TimelineTask[];
    tasksForAgent: (envId: string, threadId: string) => readonly TimelineTask[];
    tasksForCanvas: (boardId: string) => readonly TimelineTask[];
    tasksForTerminal: (envId: string, threadId: string, terminalId: string) => readonly TimelineTask[];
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
  const closedItems = $derived(listTaskClosedItems(entry.task));
  const liveTabCount = $derived(entry.task.tabUids.filter((uid) => liveTabsByUid.has(uid)).length);
  const terminalCount = $derived((entry.task.terminals ?? []).length);
  const itemCount = $derived(
    liveTabCount +
      entry.task.outlinerThreads.length +
      entry.task.agentThreads.length +
      entry.task.canvasBoards.length +
      terminalCount,
  );
  const hasItems = $derived(itemCount > 0 || closedItems.length > 0);
  const taskAgentRollup = $derived<AgentStatusRollup | null>(
    rollupAgentStatuses(
      entry.task.agentThreads.map((a) => agentByKey.get(`${a.environmentId}/${a.threadId}`)?.status ?? "idle"),
    ),
  );

  function rollupIcon(rollup: AgentStatusRollup): { readonly status: AgentThreadStatus; readonly text: string } {
    if (rollup.kind === "attention") return { status: "input", text: "text-warning" };
    if (rollup.kind === "failed") return { status: "failed", text: "text-destructive" };
    if (rollup.kind === "done") return { status: "done", text: "text-success" };
    return { status: "working", text: "text-info" };
  }
  const hasFocusedChild = $derived(
    focusedSurfaceKey !== null &&
      sidebarEntries.some((itemEntry) =>
        itemEntry.kind === "single"
          ? itemEntry.item.key === focusedSurfaceKey
          : itemEntry.items.some((m) => m.key === focusedSurfaceKey),
      ),
  );
  const tRowId = $derived(taskRowId(entry.task.id));
  const isPrivate = $derived(isTaskPrivate(entry.task));
  const hiddenPrivate = $derived(isPrivate && !entry.active);
  const effectiveExpanded = $derived(hiddenPrivate ? false : expanded);
  const displayName = $derived(taskDisplayLabel(entry.task, entry.active));
  const visibleOtherTasks = (tasks: readonly TimelineTask[]): readonly TimelineTask[] =>
    tasks.filter((t) => t.id !== entry.task.id && !isTaskPrivate(t));
  const taskIsCursor = $derived(sidebarFocused && cursorRowId === tRowId);
  const taskIsActiveStage = $derived(entry.active && (!effectiveExpanded || !hasFocusedChild));
  const taskRowSelected = $derived(taskIsCursor || taskIsActiveStage);
  const taskRowTint = $derived(rowTint(null, taskRowSelected, taskIsCursor));
  const dotTone = $derived(
    isPrivate
      ? entry.active
        ? "size-[7px] border-[1.5px] border-foreground bg-transparent"
        : "size-[6px] border-[1.5px] border-muted-foreground/70 bg-transparent"
      : entry.active
        ? cn(
            "size-[7px] surface-ceramic-swatch",
            taskDotClass(entry.task.color),
            !effectiveExpanded && hasItems && "ring-[3px] ring-foreground/15",
          )
        : cn(
            "size-[5px]",
            taskMutedDotClass(entry.task.color),
            !effectiveExpanded && hasItems && "ring-[3px] ring-muted-foreground/25",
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

  /** Shares Outliner `rowTint(null, selected, focused)`: rimmed highlight ONLY when sidebar is focused on this row. */
  function itemSelection(surfaceKey: string): { selected: boolean; focused: boolean } {
    const rId = itemRowId(entry.task.id, surfaceKey);
    const isCursor = sidebarFocused && cursorRowId === rId;
    const isStageFocused = entry.active && focusedSurfaceKey === surfaceKey;
    const isStageVisible = entry.active && visibleSurfaceKeys.has(surfaceKey);
    return {
      selected: isCursor || isStageFocused || (sidebarFocused && isStageVisible),
      focused: isCursor,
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
  {@const rowEdit = editingRow?.rowId === rId ? { doc: editingRow.doc, insert: editingRow.insert } : null}
  {#if item.kind === "outliner"}
    <TimelineItemRow
      rowId={rId}
      {depth}
      title={item.link.title}
      selected={sel.selected}
      focused={sel.focused}
      visible={entry.active && visibleSurfaceKeys.has(item.key)}
      dragging={isRowDragging(item.key)}
      {dropLine}
      editing={rowEdit}
      {onCommitEdit}
      {onCancelEdit}
      {onEditMode}
      otherTasks={visibleOtherTasks(tasksForOutliner(item.link.threadId))}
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
    {@const agentSummary = agentByKey.get(`${item.link.environmentId}/${item.link.threadId}`)}
    {@const agentStatus: AgentThreadStatus = agentSummary?.status ?? "idle"}
    {@const visual = agentStatusVisual(agentStatus)}
    {@const question = agentStatus === "input" ? (agentSummary?.questionPreview ?? null) : null}
    {@const titleClass =
      visual.emphasis === "strong"
        ? "text-foreground"
        : !sel.selected
          ? "text-muted-foreground group-hover/row:text-foreground"
          : undefined}
    <TimelineItemRow
      rowId={rId}
      {depth}
      title={item.link.title}
      selected={sel.selected}
      focused={sel.focused}
      visible={entry.active && visibleSurfaceKeys.has(item.key)}
      dragging={isRowDragging(item.key)}
      {dropLine}
      editing={rowEdit}
      {onCommitEdit}
      {onCancelEdit}
      {onEditMode}
      {titleClass}
      otherTasks={visibleOtherTasks(tasksForAgent(item.link.environmentId, item.link.threadId))}
      removeLabel={copyPlain("browser.timeline.unlink_item")}
      onOpen={(e: MouseEvent) => onOpenAgent(item.link, e.shiftKey)}
      onSplit={() =>
        onSplitSurface({ kind: "agent", environmentId: item.link.environmentId, threadId: item.link.threadId })}
      onUnsplit={groupKey ? () => onUnsplitGroup(groupKey) : undefined}
      onRemove={() => onUnlinkAgent(item.link)}
      onPointerDown={(e: PointerEvent) => beginDrag(e, item.key, { kind: "agent", ...item.link }, item.link.title)}
    >
      {#snippet leading()}<AgentStatusDot status={agentStatus} />{/snippet}
      {#snippet subline()}
        {#if question}
          <Tooltip label={question.text} side="right" class="mt-0.5 block w-full min-w-0">
            <span
              class="line-clamp-2 border-l-2 border-warning/50 pl-1.5 text-2xs/snug font-normal break-words text-muted-foreground"
              data-question-preview
            >
              {question.text}
            </span>
          </Tooltip>
          {#if question.extraCount > 0}
            <span class="block pl-2 text-3xs font-medium text-warning">
              <Copy id="agents.sidebar.more_questions" params={{ count: question.extraCount }} />
            </span>
          {/if}
        {/if}
      {/snippet}
    </TimelineItemRow>
  {:else if item.kind === "canvas"}
    <TimelineItemRow
      rowId={rId}
      {depth}
      title={item.link.title}
      selected={sel.selected}
      focused={sel.focused}
      visible={entry.active && visibleSurfaceKeys.has(item.key)}
      dragging={isRowDragging(item.key)}
      {dropLine}
      editing={rowEdit}
      {onCommitEdit}
      {onCancelEdit}
      {onEditMode}
      otherTasks={visibleOtherTasks(tasksForCanvas(item.link.boardId))}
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
      rowId={rId}
      {depth}
      title={item.link.title}
      selected={sel.selected}
      focused={sel.focused}
      visible={entry.active && visibleSurfaceKeys.has(item.key)}
      dragging={isRowDragging(item.key)}
      {dropLine}
      otherTasks={visibleOtherTasks(
        tasksForTerminal(item.link.environmentId, item.link.threadId, item.link.terminalId),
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
      rowId={rId}
      {depth}
      title={tab.title || tab.url}
      selected={sel.selected}
      focused={sel.focused}
      visible={entry.active && visibleSurfaceKeys.has(item.key)}
      dragging={isRowDragging(item.key)}
      {dropLine}
      otherTasks={visibleOtherTasks(owners)}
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
          <BrowserTabFavicon src={tab.favicon} class="size-3" />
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
  aria-label={displayName}
  class={cn("flex flex-col transition-colors", dropOver && "rounded-control bg-sidebar-accent/60 ring-2 ring-ring/40")}
  data-timeline-task={entry.task.id}
  data-drop-workspace={entry.task.id}
  data-drop-label={displayName}
>
  <div
    data-sidebar-row={tRowId}
    class={cn(
      "group relative flex items-baseline gap-1.5 rounded-control px-1.5 py-0.5 transition-colors",
      taskRowTint,
    )}
  >
    <GutterRow depth={0} selected={taskRowSelected}>
      {#snippet mark()}
        <GutterMark font="font-sans">
          <span class={cn("block shrink-0 rounded-full", dotTone)}></span>
        </GutterMark>
      {/snippet}
      {#if editingRow?.rowId === tRowId}
        <InlineVimLine
          doc={editingRow.doc}
          insert={editingRow.insert}
          onsave={(text: string) => onCommitEdit?.(text)}
          oncancel={() => onCancelEdit?.()}
          onmode={onEditMode}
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
            {displayName}
          </span>
          {#if !effectiveExpanded && !hiddenPrivate && taskAgentRollup}
            {@const ri = rollupIcon(taskAgentRollup)}
            <span
              class={cn(
                "inline-flex shrink-0 items-center gap-0.5 self-center font-sans text-3xs font-medium tabular-nums",
                ri.text,
              )}
              data-task-rollup={taskAgentRollup.kind}
            >
              <AgentStatusDot status={ri.status} />
              {#if taskAgentRollup.count > 1}{taskAgentRollup.count}{/if}
            </span>
          {/if}
          {#if !effectiveExpanded && !hiddenPrivate && itemCount > 0}
            <span class="shrink-0 font-sans text-3xs font-normal text-muted-foreground/70 tabular-nums">
              {itemCount}
            </span>
          {/if}
        </button>
      {/if}
    </GutterRow>

    {#if editingRow?.rowId !== tRowId && !hiddenPrivate}
      {#if entry.active}
        <span
          class="shrink-0 self-center font-sans text-3xs text-muted-foreground/70 tabular-nums group-hover:opacity-0"
        >
          <Copy id="browser.timeline.now_badge" />
        </span>
      {:else if entry.durationMs > 0}
        <span
          class="shrink-0 self-center font-sans text-3xs text-muted-foreground/70 tabular-nums group-hover:opacity-0"
        >
          {formatDuration(entry.durationMs)}
        </span>
      {/if}

      <RowHoverActions selected={taskRowSelected}>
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
          aria-label={copyPlain(effectiveExpanded ? "browser.timeline.collapse" : "browser.timeline.expand")}
          class="size-4 text-muted-foreground hover:text-foreground"
          onclick={(e: MouseEvent) => {
            e.stopPropagation();
            onToggleExpand();
          }}
        >
          <Icon name={effectiveExpanded ? "chevron-down" : "chevron-right"} class="size-2.5" />
        </Button>
      </RowHoverActions>
    {/if}
  </div>

  {#if effectiveExpanded && (hasItems || entry.active)}
    <div class="flex flex-col gap-0.5">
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
          {@const splitIsCursor = sidebarFocused && cursorRowId === sId}
          {@const splitSelected = splitIsCursor || (groupVisible && !splitExpanded)}
          {@const splitRollup = !splitExpanded
            ? rollupAgentStatuses(
                itemEntry.items
                  .filter((m) => m.kind === "agent")
                  .map((m) => agentByKey.get(`${m.link.environmentId}/${m.link.threadId}`)?.status ?? "idle"),
              )
            : null}
          <div
            data-reorder-task={entry.task.id}
            data-reorder-key={itemEntry.groupKey}
            data-split-group={itemEntry.groupKey}
            data-sidebar-row={sId}
            class={cn(
              "group/split relative flex items-baseline gap-1.5 rounded-control px-1.5 py-0.5 transition-colors select-none",
              rowTint(null, splitSelected, splitIsCursor),
              splitSelected
                ? "font-medium text-foreground"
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
            <GutterRow depth={1} selected={splitSelected}>
              {#snippet mark()}
                <GutterMark font="font-sans">
                  <Icon
                    name="distribute-h"
                    class={cn("size-3 shrink-0", groupVisible ? "text-foreground" : "text-muted-foreground")}
                  />
                </GutterMark>
              {/snippet}
              {#if editingRow?.rowId === sId}
                <InlineVimLine
                  doc={editingRow.doc}
                  insert={editingRow.insert}
                  placeholder={copyPlain("browser.timeline.split_view")}
                  onsave={(text: string) => onCommitEdit?.(text)}
                  oncancel={() => onCancelEdit?.()}
                  onmode={onEditMode}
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
                  {#if splitRollup}
                    {@const ri = rollupIcon(splitRollup)}
                    <span
                      class={cn(
                        "inline-flex shrink-0 items-center gap-0.5 self-center font-sans text-3xs font-medium tabular-nums",
                        ri.text,
                      )}
                      data-split-rollup={splitRollup.kind}
                    >
                      <AgentStatusDot status={ri.status} />
                      {#if splitRollup.count > 1}{splitRollup.count}{/if}
                    </span>
                  {/if}
                  {#if !splitExpanded}
                    <span class="shrink-0 font-sans text-3xs font-normal text-muted-foreground/70 tabular-nums">
                      {itemEntry.items.length}
                    </span>
                  {/if}
                </button>
              {/if}
            </GutterRow>
            {#if editingRow?.rowId !== sId}
              <RowHoverActions group="split" selected={splitSelected}>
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
              </RowHoverActions>
            {/if}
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
    </div>
  {/if}
</div>
