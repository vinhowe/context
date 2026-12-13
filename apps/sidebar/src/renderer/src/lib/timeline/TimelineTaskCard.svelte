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
  import type { TaskDragBatchEntry, TaskDragController } from "./drag.svelte";
  import { formatDuration } from "./model";
  import { itemRowId, splitRowId, taskRowId } from "./sidebar-tree";
  import {
    buildTaskSidebarEntries,
    listTaskClosedItems,
    sidebarItemLinkRef,
    sidebarItemSurface,
    type TaskSidebarItem,
  } from "./task-items";
  import SidebarTreeRow from "./SidebarTreeRow.svelte";
  import TimelineClosedTabs from "./TimelineClosedTabs.svelte";
  import TimelineItemRow from "./TimelineItemRow.svelte";
  import {
    isTaskPrivate,
    taskDisplayLabel,
    taskDotClass,
    taskMutedDotClass,
    type TaskCardEntry,
    type TaskClosedItem,
    type TaskLinkRef,
    type TimelineTask,
  } from "./types";
  import { useWorkspaceController } from "./workspace-controller.svelte";

  const {
    entry,
    expanded,
    collapsedSplits,
    closedExpanded,
    cursorRowId = null,
    sidebarFocused = false,
    selectedKeys,
    radiusFor,
    onPointerSelect,
    getDragBatchForRow,
    onBatchMoved,
    editingRow = null,
    onCommitEdit,
    onCancelEdit,
    onEditMode,
    liveTabsByUid,
    liveTitlesByKey,
    agentByKey,
    onToggleExpand,
    onToggleSplitExpand,
    onToggleClosedExpand,
    onAssignTab,
    onOpenLinkPicker,
    onAfterOpen,
    drag,
  }: {
    entry: TaskCardEntry;
    expanded: boolean;
    collapsedSplits: ReadonlySet<string>;
    closedExpanded: boolean;
    cursorRowId?: string | null;
    sidebarFocused?: boolean;
    selectedKeys: ReadonlySet<string>;
    radiusFor: (rowId: string) => string;
    onPointerSelect: (rowId: string, event: MouseEvent) => boolean;
    getDragBatchForRow: (rowId: string) => readonly TaskDragBatchEntry[] | undefined;
    onBatchMoved: () => void;
    editingRow?: { readonly rowId: string; readonly doc: string; readonly insert: "start" | "end" | false } | null;
    onCommitEdit?: (text: string) => void;
    onCancelEdit?: () => void;
    onEditMode?: (mode: VimMode) => void;
    liveTabsByUid: ReadonlyMap<string, BrowserTabSummary>;
    liveTitlesByKey: ReadonlyMap<string, string>;
    agentByKey: ReadonlyMap<string, AgentThreadSummary>;
    onToggleExpand: () => void;
    onToggleSplitExpand: (splitId: string) => void;
    onToggleClosedExpand: () => void;
    onAssignTab: (tab: BrowserTabSummary) => void;
    onOpenLinkPicker: (kind: "tabs" | "outliner" | "agents" | "canvas" | "terminals") => void;
    onAfterOpen: () => void;
    drag: TaskDragController;
  } = $props();

  const ctrl = useWorkspaceController();

  const dropOver = $derived(drag.isOver(entry.task.id));
  const sidebarEntries = $derived(buildTaskSidebarEntries(entry.task, liveTabsByUid, liveTitlesByKey));
  const closedItems = $derived(listTaskClosedItems(entry.task));
  const itemCount = $derived(
    entry.task.items.filter((item) => item.kind !== "browser" || liveTabsByUid.has(item.tabUid)).length,
  );
  const hasItems = $derived(itemCount > 0 || closedItems.length > 0);
  const taskAgentRollup = $derived<AgentStatusRollup | null>(ctrl.taskAgentRollups.get(entry.task.id) ?? null);

  function rollupIcon(rollup: AgentStatusRollup): { readonly status: AgentThreadStatus; readonly text: string } {
    if (rollup.kind === "attention") return { status: "input", text: "text-warning" };
    if (rollup.kind === "failed") return { status: "failed", text: "text-destructive" };
    return { status: "done", text: "text-success" };
  }

  const hasFocusedChild = $derived(
    ctrl.focusedSurfaceKey !== null &&
      sidebarEntries.some((itemEntry) =>
        itemEntry.kind === "single"
          ? itemEntry.item.key === ctrl.focusedSurfaceKey
          : itemEntry.items.some((m) => m.key === ctrl.focusedSurfaceKey),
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
  const taskIsVisual = $derived(selectedKeys.has(tRowId));
  const taskIsActiveStage = $derived(entry.active && (!effectiveExpanded || !hasFocusedChild));
  const taskRowSelected = $derived(taskIsCursor || taskIsVisual || taskIsActiveStage);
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
    rowId: string,
    surfaceKey: string,
    item: TaskLinkRef,
    label: string,
    dragWholeGroup = false,
  ): void {
    const batchItems = getDragBatchForRow(rowId);
    const dragLabel = batchItems && batchItems.length > 1 ? `${batchItems.length} items` : label;
    drag.begin(
      event,
      {
        key: `${entry.task.id}:${dragWholeGroup ? "group:" : ""}${surfaceKey}`,
        surfaceKey,
        item,
        fromTaskId: entry.task.id,
        label: dragLabel,
        dragWholeGroup,
        ...(batchItems && batchItems.length > 1 ? { batchItems } : {}),
      },
      {
        onMove: ctrl.moveSurfaceAndSync,
        onMoveBatch: (reqs) => {
          ctrl.moveSurfacesBatchAndSync(reqs);
          onBatchMoved();
        },
        onPlace: ctrl.placeTaskItemAndSync,
        onStageDrop: (req) => {
          if (ctrl.dropSurfaceOnStagePane(req)) onAfterOpen();
        },
      },
    );
  }

  function isRowDragging(surfaceKey: string, dragWholeGroup = false): boolean {
    if (!drag.dragging || !drag.active) return false;
    if (drag.active.batchItems?.some((b) => b.fromTaskId === entry.task.id && b.surfaceKey === surfaceKey)) {
      return true;
    }
    return drag.active.key === `${entry.task.id}:${dragWholeGroup ? "group:" : ""}${surfaceKey}`;
  }

  /** Shares Outliner `rowTint(null, selected, focused, visual)`: rimmed highlight or fused amber VISUAL capsule. */
  function itemSelection(surfaceKey: string): { selected: boolean; focused: boolean; visual: boolean; radius: string } {
    const rId = itemRowId(entry.task.id, surfaceKey);
    const isCursor = sidebarFocused && cursorRowId === rId;
    const visual = selectedKeys.has(rId);
    const isStageFocused = entry.active && ctrl.focusedSurfaceKey === surfaceKey;
    const isStageVisible = entry.active && ctrl.visibleSurfaceKeys.has(surfaceKey);
    return {
      selected: isCursor || visual || isStageFocused || (sidebarFocused && isStageVisible),
      focused: isCursor,
      visual,
      radius: radiusFor(rId),
    };
  }

  function ownersForItem(item: TaskSidebarItem): readonly TimelineTask[] {
    return ctrl.timeline.tasksForSurface(sidebarItemSurface(item));
  }

  function openItem(item: TaskSidebarItem, split: boolean): void {
    const taskId = entry.task.id;
    if (item.kind === "tab") ctrl.openBrowserTab(item.tab.uid, split, taskId);
    else if (item.kind === "outliner") ctrl.openOutlinerThread(item.link.threadId, split, taskId);
    else if (item.kind === "agent") ctrl.openAgentThread(item.link.environmentId, item.link.threadId, split, taskId);
    else if (item.kind === "canvas") ctrl.openCanvasBoard(item.link.boardId, split, taskId);
    else {
      ctrl.openTerminal(
        {
          environmentId: item.link.environmentId,
          threadId: item.link.threadId,
          terminalId: item.link.terminalId,
          ...(item.link.cwd ? { cwd: item.link.cwd } : {}),
        },
        split,
        taskId,
      );
    }
    onAfterOpen();
  }

  function removeItem(item: TaskSidebarItem, shared: boolean): void {
    const taskId = entry.task.id;
    if (item.kind === "tab") {
      if (shared) {
        ctrl.timeline.closeSharedTabInTask(taskId, item.tab);
        ctrl.pruneSlots();
      } else {
        ctrl.closeTab(item.tab.uid);
      }
      return;
    }
    if (item.kind === "terminal") {
      ctrl.timeline.toggleSurface(taskId, { kind: "terminal", ...item.link });
      ctrl.pruneSlots();
      return;
    }
    ctrl.timeline.closeTaskLink(
      taskId,
      item.kind === "agent"
        ? { kind: "agent", ...item.link }
        : item.kind === "canvas"
          ? { kind: "canvas", ...item.link }
          : { kind: "outliner", ...item.link },
    );
    ctrl.pruneSlots();
  }

  function restoreClosedItem(item: TaskClosedItem, split: boolean): void {
    if (item.kind === "tab") ctrl.reopenClosedTabForTask(entry.task.id, item, split);
    else ctrl.restoreClosedLinkAndSync(entry.task.id, item, split);
    onAfterOpen();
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
  {@const rowEdit =
    item.kind !== "tab" && editingRow?.rowId === rId ? { doc: editingRow.doc, insert: editingRow.insert } : null}
  {@const owners = ownersForItem(item)}
  {@const shared = item.kind === "tab" && owners.length > 1}
  {@const title = item.kind === "tab" ? item.tab.title || item.tab.url : item.link.title}
  {@const agentSummary =
    item.kind === "agent" ? agentByKey.get(`${item.link.environmentId}/${item.link.threadId}`) : undefined}
  {@const agentStatus: AgentThreadStatus = agentSummary?.status ?? "idle"}
  {@const agentQuestion =
    item.kind === "agent" && agentStatus === "input" ? (agentSummary?.questionPreview ?? null) : null}
  {@const titleClass =
    item.kind === "agent"
      ? agentStatusVisual(agentStatus).emphasis === "strong"
        ? "text-foreground"
        : !sel.selected
          ? "text-muted-foreground group-hover/row:text-foreground"
          : undefined
      : undefined}
  {#snippet tabAssignAction()}
    {#if item.kind === "tab"}
      {@const tab = item.tab}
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
    {/if}
  {/snippet}
  {#snippet agentQuestionSubline()}
    {#if agentQuestion}
      <Tooltip label={agentQuestion.text} side="right" class="mt-0.5 block w-full min-w-0">
        <span
          class="line-clamp-2 border-l-2 border-warning/50 pl-1.5 text-2xs/snug font-normal break-words text-muted-foreground"
          data-question-preview
        >
          {agentQuestion.text}
        </span>
      </Tooltip>
      {#if agentQuestion.extraCount > 0}
        <span class="block pl-2 text-3xs font-medium text-warning">
          <Copy id="agents.sidebar.more_questions" params={{ count: agentQuestion.extraCount }} />
        </span>
      {/if}
    {/if}
  {/snippet}
  <TimelineItemRow
    rowId={rId}
    {depth}
    {title}
    selected={sel.selected}
    focused={sel.focused}
    visual={sel.visual}
    radius={sel.radius}
    visible={entry.active && ctrl.visibleSurfaceKeys.has(item.key)}
    dragging={isRowDragging(item.key)}
    {dropLine}
    {dropDepth}
    editing={rowEdit}
    {onCommitEdit}
    {onCancelEdit}
    {onEditMode}
    {titleClass}
    otherTasks={visibleOtherTasks(owners)}
    removeLabel={copyPlain(
      item.kind === "tab"
        ? shared
          ? "browser.timeline.unlink_tab"
          : "browser.sidebar.close_tab"
        : "browser.timeline.unlink_item",
    )}
    extraAction={item.kind === "tab" ? tabAssignAction : undefined}
    subline={agentQuestion ? agentQuestionSubline : undefined}
    onOpen={(e: MouseEvent) => {
      if (onPointerSelect(rId, e)) return;
      openItem(item, e.altKey);
    }}
    onSplit={() => ctrl.splitWithSurface(sidebarItemSurface(item))}
    onUnsplit={groupKey ? () => ctrl.unsplitGroupAndSync(entry.task.id, groupKey) : undefined}
    onRemove={() => removeItem(item, shared)}
    onPointerDown={(e: PointerEvent) => beginDrag(e, rId, item.key, sidebarItemLinkRef(item), title)}
  >
    {#snippet leading()}
      {#if item.kind === "tab"}
        {#if item.tab.loading}
          <Icon name="loader" class="size-3 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" />
        {:else if item.tab.favicon}
          <BrowserTabFavicon src={item.tab.favicon} class="size-3" />
        {:else}
          <Icon name="globe" class="size-3 shrink-0 text-muted-foreground" />
        {/if}
      {:else if item.kind === "agent"}
        <AgentStatusDot status={agentStatus} />
      {:else if item.kind === "outliner"}
        <Icon name="list-tree" class="size-3 shrink-0 text-muted-foreground" />
      {:else if item.kind === "canvas"}
        <Icon name="pen" class="size-3 shrink-0 text-muted-foreground" />
      {:else}
        <Icon name="terminal" class="size-3 shrink-0 text-muted-foreground" />
      {/if}
    {/snippet}
  </TimelineItemRow>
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
        if (ctrl.timeline.state.activeTaskId !== entry.task.id) ctrl.switchTaskAndRestore(entry.task.id);
        ctrl.openNewBrowserTab();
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
          ctrl.pauseTaskAndRestore();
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
          ctrl.deleteTaskAndSync(entry.task.id);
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
    visual={taskIsVisual}
    radius={radiusFor(tRowId)}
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
        onclick={(e: MouseEvent) => {
          if (onPointerSelect(tRowId, e)) return;
          ctrl.switchTaskAndRestore(entry.task.id);
          onAfterOpen();
        }}
      >
        <span
          class={cn(
            "min-w-0 truncate font-sans tracking-tight",
            entry.active ? "font-medium text-foreground" : "text-sidebar-foreground hover:text-foreground",
          )}
        >
          {displayName}
        </span>
        {#if !effectiveExpanded && taskAgentRollup}
          {@const ri = rollupIcon(taskAgentRollup)}
          <span
            class={cn(
              "inline-flex shrink-0 items-center gap-0.5 self-center font-sans text-3xs font-medium tabular-nums",
              hiddenPrivate && "ml-auto",
              ri.text,
            )}
            data-task-rollup={taskAgentRollup.kind}
          >
            <AgentStatusDot status={ri.status} />
            {#if !hiddenPrivate && taskAgentRollup.count > 1}{taskAgentRollup.count}{/if}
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
        {@const groupVisible = entry.active && itemEntry.items.some((m) => ctrl.visibleSurfaceKeys.has(m.key))}
        {@const groupDropLine = drag.reorderLineFor(entry.task.id, splitGroupKey, "split-header")}
        {@const splitIsCursor = sidebarFocused && cursorRowId === sId}
        {@const splitIsVisual = selectedKeys.has(sId)}
        {@const splitSelected = splitIsCursor || splitIsVisual || (groupVisible && !splitExpanded)}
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
                ctrl.unsplitGroupAndSync(entry.task.id, splitGroupKey);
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
          visual={splitIsVisual}
          radius={radiusFor(sId)}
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
            beginDrag(e, sId, splitGroupKey, sidebarItemLinkRef(firstMember), splitHeaderTitle, true);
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
              onclick={(e: MouseEvent) => {
                if (onPointerSelect(sId, e)) return;
                ctrl.focusSplitGroupAndSync(entry.task.id, itemEntry.groupKey);
                onAfterOpen();
              }}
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
      {selectedKeys}
      {radiusFor}
      {onPointerSelect}
      onToggle={onToggleClosedExpand}
      onRestoreItem={restoreClosedItem}
      onDismissItem={(item: TaskClosedItem) => ctrl.timeline.dismissClosedItem(entry.task.id, item)}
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
