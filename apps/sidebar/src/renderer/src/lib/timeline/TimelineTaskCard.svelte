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
  import InlineVimLine from "../InlineVimLine.svelte";
  import { copyPlain } from "../copy";
  import type { TaskDragController } from "./drag.svelte";
  import { formatDuration } from "./model";
  import { itemRowId, splitRowId, taskRowId } from "./sidebar-tree";
  import { buildTaskSidebarEntries, listTaskClosedItems, sidebarItemLinkRef, type TaskSidebarItem } from "./task-items";
  import SidebarTreeRow from "./SidebarTreeRow.svelte";
  import TimelineClosedTabs from "./TimelineClosedTabs.svelte";
  import TimelineItemRow from "./TimelineItemRow.svelte";
  import {
    isTaskPrivate,
    taskDisplayLabel,
    taskDotClass,
    taskMutedDotClass,
    type MoveSurfaceRequest,
    type PaneSurface,
    type PlaceTaskItemRequest,
    type StageDropRequest,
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
    onPlaceItem,
    onStageDrop,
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
    onPlaceItem: (req: PlaceTaskItemRequest) => void;
    onStageDrop: (req: StageDropRequest) => void;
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
  const showTaskMeta = $derived(editingRow?.rowId !== tRowId && !hiddenPrivate);
  const hasTaskTrailing = $derived(showTaskMeta && (entry.active || entry.durationMs > 0));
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

  function beginDrag(
    event: PointerEvent,
    surfaceKey: string,
    item: TaskLinkRef,
    label: string,
    dragWholeGroup = false,
  ): void {
    drag.begin(
      event,
      {
        key: `${entry.task.id}:${dragWholeGroup ? "group:" : ""}${surfaceKey}`,
        surfaceKey,
        item,
        fromTaskId: entry.task.id,
        label,
        dragWholeGroup,
      },
      { onMove: onMoveSurface, onPlace: onPlaceItem, onStageDrop },
    );
  }

  function isRowDragging(surfaceKey: string, dragWholeGroup = false): boolean {
    return drag.dragging && drag.active?.key === `${entry.task.id}:${dragWholeGroup ? "group:" : ""}${surfaceKey}`;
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
  dropLine: "before" | "after" | "into" | null,
  dropDepth?: number,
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
      {dropDepth}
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
      {dropDepth}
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
      {dropDepth}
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
      {dropDepth}
      editing={rowEdit}
      {onCommitEdit}
      {onCancelEdit}
      {onEditMode}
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
      {dropDepth}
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

{#snippet taskTrailing()}
  {#if entry.active}
    <span class="font-sans text-3xs text-muted-foreground/70 tabular-nums">
      <Copy id="browser.timeline.now_badge" />
    </span>
  {:else if entry.durationMs > 0}
    <span class="font-sans text-3xs text-muted-foreground/70 tabular-nums">
      {formatDuration(entry.durationMs)}
    </span>
  {/if}
{/snippet}

{#snippet taskActions()}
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
{/snippet}

<div
  role="region"
  aria-label={displayName}
  class={cn("flex flex-col transition-colors", dropOver && "rounded-control bg-sidebar-accent/60 ring-2 ring-ring/40")}
  data-timeline-task={entry.task.id}
  data-drop-workspace={entry.task.id}
  data-drop-label={displayName}
>
  <SidebarTreeRow
    rowId={tRowId}
    depth={0}
    selected={taskRowSelected}
    focused={taskIsCursor}
    trailing={hasTaskTrailing ? taskTrailing : undefined}
    actions={showTaskMeta ? taskActions : undefined}
  >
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
  </SidebarTreeRow>

  {#if effectiveExpanded && (hasItems || entry.active)}
    {#each sidebarEntries as itemEntry (itemEntry.kind === "single" ? itemEntry.item.key : `split:${itemEntry.groupKey}`)}
      {#if itemEntry.kind === "single"}
        <div data-reorder-task={entry.task.id} data-reorder-key={itemEntry.item.key} data-reorder-role="single">
          {@render renderSidebarItem(
            itemEntry.item,
            1,
            null,
            drag.reorderLineFor(entry.task.id, itemEntry.item.key, "single"),
          )}
        </div>
      {:else}
        {@const splitGroupKey = itemEntry.groupKey}
        {@const sId = splitRowId(entry.task.id, splitGroupKey)}
        {@const splitExpanded = !collapsedSplits.has(sId)}
        {@const groupVisible = entry.active && itemEntry.items.some((m) => visibleSurfaceKeys.has(m.key))}
        {@const groupDropLine = drag.reorderLineFor(entry.task.id, splitGroupKey, "split-header")}
        {@const splitIsCursor = sidebarFocused && cursorRowId === sId}
        {@const splitSelected = splitIsCursor || (groupVisible && !splitExpanded)}
        {@const firstMember = itemEntry.items[0]}
        {@const splitHeaderTitle = itemEntry.label ?? copyPlain("browser.timeline.split_view")}
        {@const splitRollup = !splitExpanded
          ? rollupAgentStatuses(
              itemEntry.items
                .filter((m) => m.kind === "agent")
                .map((m) => agentByKey.get(`${m.link.environmentId}/${m.link.threadId}`)?.status ?? "idle"),
            )
          : null}
        {#snippet splitActions()}
          <Tooltip label={copyPlain("browser.multiplex.separate_split")} side="top">
            <Button
              variant="ghost"
              size="icon-xs"
              tabindex={-1}
              aria-label={copyPlain("browser.multiplex.separate_split")}
              class="size-4 text-muted-foreground hover:text-foreground"
              onclick={(e: MouseEvent) => {
                e.stopPropagation();
                onUnsplitGroup(splitGroupKey);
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
        {/snippet}
        <SidebarTreeRow
          rowId={sId}
          depth={1}
          selected={splitSelected}
          focused={splitIsCursor}
          dropLine={groupDropLine}
          data-reorder-task={entry.task.id}
          data-reorder-key={itemEntry.groupKey}
          data-reorder-group={itemEntry.groupKey}
          data-reorder-role="split-header"
          data-reorder-expanded={splitExpanded ? "true" : "false"}
          data-split-group={itemEntry.groupKey}
          actions={editingRow?.rowId === sId ? undefined : splitActions}
          class={cn(
            "select-none",
            isRowDragging(splitGroupKey, true) && "opacity-45",
            splitSelected
              ? "font-medium text-foreground"
              : groupVisible
                ? "text-foreground"
                : "text-muted-foreground hover:text-foreground",
          )}
          onpointerdown={(e: PointerEvent) => {
            if (!firstMember || editingRow?.rowId === sId) return;
            beginDrag(e, splitGroupKey, sidebarItemLinkRef(firstMember), splitHeaderTitle, true);
          }}
        >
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
        </SidebarTreeRow>
        {#if splitExpanded}
          {#each itemEntry.items as member, mIdx (member.key)}
            <div
              data-reorder-task={entry.task.id}
              data-reorder-key={member.key}
              data-reorder-group={itemEntry.groupKey}
              data-reorder-role="split-member"
              data-reorder-last-member={mIdx === itemEntry.items.length - 1 ? "true" : undefined}
            >
              {@render renderSidebarItem(
                member,
                2,
                itemEntry.groupKey,
                drag.reorderLineFor(entry.task.id, member.key, "split-member"),
                drag.reorderDepthFor(entry.task.id, member.key, "split-member"),
              )}
            </div>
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
      <SidebarTreeRow depth={1} class="text-muted-foreground">
        {#snippet mark()}
          <GutterMark font="font-sans" ariaHidden><span class="size-1"></span></GutterMark>
        {/snippet}
        <span class="font-sans text-2xs"><Copy id="browser.timeline.empty_task" /></span>
      </SidebarTreeRow>
    {/if}
  {/if}
</div>
